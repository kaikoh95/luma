import CoreImage
import CoreMedia
@preconcurrency import ReplayKit
import SwiftUI
#if os(iOS) && canImport(ScreenCaptureKit)
@preconcurrency import ScreenCaptureKit
#endif

/// Task panel permission never starts a screen stream. Every stream belongs to
/// one request, one phone-side decision and one system capture session.
@MainActor @Observable
final class PhoneScreen {
    private(set) var request: PhoneScreenRequest?
    private(set) var starting = false
    private(set) var sharing = false
    private var dismissed: String?
    @ObservationIgnored private var hub: Hub?
    @ObservationIgnored private var source: (any ScreenSource)?
    @ObservationIgnored private var transfer: Task<Void, Never>?
    @ObservationIgnored private var expiry: Task<Void, Never>?

    var fullDisplay: Bool {
        #if os(iOS) && canImport(ScreenCaptureKit)
        if #available(iOS 27, *) { return true }
        #endif
        return false
    }

    func refresh(_ snapshot: Snapshot, hub: Hub) {
        guard snapshot.canShareTaskPreviews, let next = snapshot.phoneScreen else {
            stop()
            return
        }
        if request?.id == next.id, request?.viewer == next.viewer, self.hub === hub,
           next.pending() || (next.state == "sharing" && (starting || sharing)) { return }
        stop()
        guard next.pending(), next.id != dismissed, let deadline = next.expiresAt else { return }
        request = next
        self.hub = hub
        let delay = max(0, deadline - Int64(Date.now.timeIntervalSince1970 * 1000))
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            self?.stop()
        }
    }

    func accept(_ pending: PhoneScreenRequest) {
        guard pending == request, pending.pending(), !sharing, !starting, hub != nil,
              UIApplication.shared.isProtectedDataAvailable, UIApplication.shared.applicationState == .active else { return }
        let source: any ScreenSource
        #if os(iOS) && canImport(ScreenCaptureKit)
        if #available(iOS 27, *) { source = DisplayCapture() }
        else { source = AppCapture() }
        #else
        source = AppCapture()
        #endif
        starting = true
        self.source = source
        source.start { [weak self, weak source] ready in
            guard let self, let source, self.source === source else { return }
            guard ready, pending.pending(), let hub = self.hub else { self.stop(); return }
            self.transfer = Task { [weak self] in
                var missing = 0
                while !Task.isCancelled, let self, self.source === source {
                    guard source.isRunning, UIApplication.shared.isProtectedDataAvailable else { self.stop(); return }
                    if let jpeg = source.frames.latest {
                        missing = 0
                        if !self.fullDisplay, UIApplication.shared.applicationState != .active {
                            if self.sharing { self.stop(); return }
                        } else {
                            let accepted = try? await hub.phoneScreen(id: pending.id, frame: jpeg, fullDisplay: self.fullDisplay)
                            guard !Task.isCancelled, self.source === source else { return }
                            guard accepted == true else { self.stop(); return }
                            self.expiry?.cancel()
                            self.starting = false
                            self.sharing = true
                        }
                    } else {
                        missing += 1
                        if missing >= 10 { self.stop(); return }
                    }
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                }
            }
        }
    }

    func deactivate(_ phase: ScenePhase) {
        // The permission sheet itself can temporarily make the scene inactive.
        if !fullDisplay && (phase == .background || sharing) { stop() }
    }

    func stop() {
        guard let request else { return }
        dismissed = request.id
        self.request = nil
        sharing = false
        starting = false
        expiry?.cancel()
        expiry = nil
        transfer?.cancel()
        transfer = nil
        let old = source
        source = nil
        old?.stop()
        if let hub { Task { _ = try? await hub.phoneScreen(id: request.id) } }
        hub = nil
    }
}

struct PhoneScreenBar: View {
    let screen: PhoneScreen
    let request: PhoneScreenRequest

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if screen.starting || screen.sharing {
                HStack {
                    Label(screen.sharing ? (screen.fullDisplay ? "Sharing screen" : "Sharing Luma") : "Starting screen share…",
                          systemImage: "rectangle.on.rectangle")
                    Spacer()
                    Button("Stop", role: .destructive) { screen.stop() }.buttonStyle(.bordered)
                        .accessibilityLabel("Stop sharing screen")
                }
                Text(verbatim: request.viewer).font(.caption)
            } else {
                Text(verbatim: request.viewer + " wants to see your screen.").fontWeight(.semibold)
                Text(screen.fullDisplay
                    ? "Share your display, including other apps, until you stop. Hide private information before sharing."
                    : "Only Luma is visible. Sharing ends when you leave the app. Hide private information before sharing.")
                    .font(.footnote)
                ViewThatFits(in: .horizontal) {
                    HStack { controls }.fixedSize()
                    VStack(alignment: .leading) { controls }
                }
            }
        }
        .font(.subheadline).foregroundStyle(Color.ink).padding(12)
        .frame(maxWidth: .infinity, alignment: .leading).background(Color.foam)
    }

    @ViewBuilder private var controls: some View {
        Button("Share screen") { screen.accept(request) }.buttonStyle(.borderedProminent)
        Button("Decline") { screen.stop() }.buttonStyle(.bordered)
    }
}

@MainActor private protocol ScreenSource: AnyObject {
    var frames: ScreenFrames { get }
    var isRunning: Bool { get }
    func start(_ changed: @escaping @MainActor @Sendable (Bool) -> Void)
    func stop()
}

/// The sample handler runs on the system capture queue. Compress synchronously
/// before the system reuses that buffer. Keep only the latest bounded JPEG.
private final class ScreenFrames: @unchecked Sendable {
    private let lock = NSLock()
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var last = -Double.infinity
    private var current: Data?
    private var stopped = false

    var latest: Data? { lock.withLock { current } }
    func clear() { lock.withLock { stopped = true; current = nil } }

    func receive(_ sample: CMSampleBuffer, orientation: Int32 = 1) {
        let now = ProcessInfo.processInfo.systemUptime
        let needed = lock.withLock {
            guard !stopped, now - last >= 0.95 else { return false }
            last = now
            return true
        }
        guard sample.isValid, sample.dataReadiness == .ready, let buffer = sample.imageBuffer else {
            lock.withLock { current = nil }
            return
        }
        guard needed else { return }
        let raw = CIImage(cvPixelBuffer: buffer).oriented(forExifOrientation: orientation)
        guard raw.extent.width > 0, raw.extent.height > 0 else {
            lock.withLock { current = nil }
            return
        }
        for edge in [760, 540, 360] {
            let ratio = min(1, CGFloat(edge) / max(raw.extent.width, raw.extent.height))
            let scaled = raw.transformed(by: CGAffineTransform(scaleX: ratio, y: ratio))
            guard let cg = context.createCGImage(scaled, from: scaled.extent) else { continue }
            let image = UIImage(cgImage: cg)
            for quality in [0.65, 0.35] {
                if let data = image.jpegData(compressionQuality: quality), data.count <= 15_000 {
                    lock.withLock { if !stopped { current = data } }
                    return
                }
            }
        }
        lock.withLock { current = nil }
    }
}

@MainActor private final class AppCapture: NSObject, ScreenSource, RPScreenRecorderDelegate {
    let frames = ScreenFrames()
    private let recorder = RPScreenRecorder.shared()
    var isRunning: Bool { recorder.isRecording && recorder.isAvailable }
    private var changed: (@MainActor @Sendable (Bool) -> Void)?

    func start(_ changed: @escaping @MainActor @Sendable (Bool) -> Void) {
        guard recorder.isAvailable, !recorder.isRecording else { changed(false); return }
        self.changed = changed
        recorder.delegate = self
        recorder.isCameraEnabled = false
        recorder.isMicrophoneEnabled = false
        recorder.startCapture(handler: { @Sendable [frames] sample, type, error in
            if error != nil { Task { @MainActor in changed(false) }; return }
            guard type == .video else { return }
            let orientation = CMGetAttachment(sample, key: RPVideoSampleOrientationKey as CFString,
                                              attachmentModeOut: nil) as? NSNumber
            frames.receive(sample, orientation: orientation?.int32Value ?? 1)
        }, completionHandler: { @Sendable [self] error in
            Task { @MainActor in
                guard self.changed != nil else {
                    if error == nil { self.recorder.stopCapture(handler: nil) }
                    return
                }
                changed(error == nil)
            }
        })
    }

    nonisolated func screenRecorder(_ screenRecorder: RPScreenRecorder, didStopRecordingWith previewViewController: RPPreviewViewController?,
                                    error: (any Error)?) {
        Task { @MainActor in self.changed?(false) }
    }

    func stop() {
        frames.clear()
        changed = nil
        if recorder.delegate === self {
            recorder.delegate = nil
            if recorder.isRecording { recorder.stopCapture(handler: nil) }
        }
    }
}

#if os(iOS) && canImport(ScreenCaptureKit)
@available(iOS 27, *)
@MainActor private final class DisplayCapture: NSObject, ScreenSource, SCContentSharingPickerObserver, SCStreamOutput, SCStreamDelegate {
    nonisolated let frames = ScreenFrames()
    private let picker = SCContentSharingPicker.shared
    private var stream: SCStream?
    var isRunning: Bool { stream != nil && picker.isActive }
    private var changed: (@MainActor @Sendable (Bool) -> Void)?

    func start(_ changed: @escaping @MainActor @Sendable (Bool) -> Void) {
        guard !picker.isActive else { changed(false); return }
        self.changed = changed
        var config = SCContentSharingPickerConfiguration()
        config.showsMicrophoneControl = false
        picker.defaultConfiguration = config
        picker.add(self)
        picker.isActive = true
        picker.present()
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        Task { @MainActor in
            guard let changed, self.stream == nil else { return }
            let settings = SCStreamConfiguration()
            settings.capturesAudio = false
            settings.minimumFrameInterval = CMTime(value: 1, timescale: 1)
            let source = SCStream(filter: filter, configuration: settings, delegate: self)
            self.stream = source
            do {
                try source.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "Luma.phoneScreen"))
                try await source.startCapture()
                guard self.stream === source else { try? await source.stopCapture(); return }
                changed(true)
            } catch { changed(false) }
        }
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) { ended() }
    nonisolated func contentSharingPickerStartDidFailWithError(_ error: any Error) { ended() }
    nonisolated func stream(_ stream: SCStream, didStopWithError error: any Error) { ended() }

    nonisolated private func ended() {
        frames.clear()
        Task { @MainActor in self.changed?(false) }
    }

    nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen,
              let metadata = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let raw = metadata.first?[.status] as? Int, let status = SCFrameStatus(rawValue: raw) else { ended(); return }
        if status == .idle { return }
        guard status == .complete || status == .started else { ended(); return }
        frames.receive(sample)
    }

    func stop() {
        frames.clear()
        guard changed != nil else { return }
        changed = nil
        picker.remove(self)
        picker.isActive = false
        if let stream { Task { try? await stream.stopCapture() } }
        stream = nil
    }
}
#endif
