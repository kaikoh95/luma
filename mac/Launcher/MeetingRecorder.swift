import AppKit
import AVFoundation
import ScreenCaptureKit
import SwiftUI

@MainActor
protocol MeetingControl: AnyObject {
    var clock: MeetingLifecycle { get }
    func openSetup(forNote: Bool)
    func stop()
    func finishBeforeQuit() -> Bool
}

// Start and Stop return asynchronously. Stop may arrive before startup has
// finished, and the file can finish before or after the stream stops.
struct MeetingLifecycle {
    enum Phase { case ready, starting, recording, stopping }
    private(set) var phase = Phase.ready
    private(set) var streamEnded = false
    private(set) var saved: Bool?
    var active: Bool { phase != .ready }
    var finished: Bool { streamEnded && saved != nil }

    mutating func start() {
        self = MeetingLifecycle()
        phase = .starting
    }
    mutating func started() -> Bool {
        if phase == .starting { phase = .recording }
        return phase == .stopping && !streamEnded
    }
    mutating func requestStop() -> Bool {
        let issueStop = phase == .recording
        if active { phase = .stopping }
        return issueStop
    }
    mutating func streamFinished() {
        streamEnded = true
        phase = .stopping
    }
    mutating func outputFinished(_ success: Bool) {
        if saved == nil { saved = success }
    }
}

#if compiler(>=6.0)
// Each invocation has a fresh observer. An old picker reply can't supply a
// source to a subsequent request. In particular, the picker never starts work.
@available(macOS 15, *)
private final class MeetingPicker: NSObject, SCContentSharingPickerObserver {
    let reply: @MainActor (MeetingPicker, SCContentFilter?, Bool) -> Void
    init(_ reply: @escaping @MainActor (MeetingPicker, SCContentFilter?, Bool) -> Void) {
        self.reply = reply
    }
    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter,
                              for stream: SCStream?) {
        guard stream == nil else { return }
        Task { @MainActor in reply(self, filter, false) }
    }
    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        guard stream == nil else { return }
        Task { @MainActor in reply(self, nil, false) }
    }
    func contentSharingPickerStartDidFailWithError(_ error: Error) {
        Task { @MainActor in reply(self, nil, true) }
    }
}

@available(macOS 15, *)
@MainActor
final class MeetingRecorder: NSObject, ObservableObject, MeetingControl, NSWindowDelegate {
    @Published var options = MeetingOptions() {
        didSet {
            consent = false
            warning = nil
        }
    }
    @Published var consent = false
    @Published private(set) var choosing = false
    @Published private(set) var source: String?
    @Published var fileName = "" {
        didSet { consent = false }
    }
    var validName: Bool { RecordingDestination.validName(fileName) }
    var destination: URL? { output?.savedURL }
    @Published private(set) var warning: String?
    @Published private(set) var saved = false
    @Published private(set) var clock = MeetingLifecycle()
    @Published private(set) var started = Date()
    @Published private(set) var needsMic = false
    private let canUse: () -> Bool
    private let transcribe: (URL) -> Void
    private let stopItem = NSMenuItem(title: "Stop Recording", action: nil, keyEquivalent: "")
    private var setup: NSWindow?
    private var control: NSPanel?
    private var output: RecordingDestination?
    private var picker: MeetingPicker?
    private var filter: SCContentFilter?
    private var stream: SCStream?
    private var movie: SCRecordingOutput?
    private var sound: MeetingAudio?
    private var attempt = UUID()
    private var watchdog: Task<Void, Never>?
    private var quitting = false
    private var interrupted = false
    private var recordedFile: LocalRecording?
    // Contract 5.12, THE MAC'S RECORDER: where the take of this setup goes, and the take itself.
    private var target: NoteTake.Target?
    @Published private(set) var take: NoteTake.Take?
    var closeTitle: String { take?.state == .failed ? "Keep on This Mac" : saved ? "Done" : "Cancel" }
    func retryTake() {
        if let take { NoteTake.shared.retry(take) }
    }

    init(menu: NSMenu, canUse: @escaping () -> Bool, transcribe: @escaping (URL) -> Void) {
        self.canUse = canUse
        self.transcribe = transcribe
        super.init()
        stopItem.target = self
        stopItem.action = #selector(stop)
        stopItem.isHidden = true
        stopItem.image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(paletteColors: [.systemRed]))
        menu.insertItem(stopItem, at: 0)
        let center = NSWorkspace.shared.notificationCenter
        for notification in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
                             NSWorkspace.sessionDidResignActiveNotification] {
            center.addObserver(self, selector: #selector(suspend(_:)), name: notification, object: nil)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(suspend(_:)),
            name: NSApplication.willHideNotification, object: NSApp)
        NotificationCenter.default.addObserver(self, selector: #selector(updateScreen(_:)),
            name: NSApplication.didChangeScreenParametersNotification, object: NSApp)
    }

    private var foreground: Bool {
        NSApp.isActive && !NSApp.isHidden && setup?.isKeyWindow == true &&
            setup?.isVisible == true && setup?.attachedSheet == nil && !choosing && !clock.active
    }

    private(set) var noteMode = false

    func openSetup(forNote: Bool) {
        // The press in the editor named its note and block. It is taken once, also where no new setup opens.
        let aimed = forNote ? NoteTake.shared.takeTarget() : nil
        if let control { control.orderFrontRegardless(); return }
        guard NSApp.modalWindow == nil else { return }
        if let setup { setup.makeKeyAndOrderFront(nil); return }
        noteMode = forNote
        target = aimed
        fileName = RecordingDestination.datedName()
        let window = NSWindow(contentViewController: NSHostingController(rootView: MeetingSetup(recorder: self)))
        window.title = "Record Meeting or Screen"
        window.styleMask = [.titled, .closable]
        window.delegate = self
        window.isRestorable = false
        window.isReleasedWhenClosed = false
        window.center()
        setup = window
        window.makeKeyAndOrderFront(nil)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if clock.active { stop(); return false }
        return true
    }
    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, window === setup else { return }
        output = nil
        resetPicker()
        setup = nil
        recordedFile = nil
        if let take, take.state == .failed { NoteTake.shared.leave(take) }
        take = nil
        target = nil
        options = MeetingOptions()
        saved = false
        needsMic = false
    }

    @objc private func suspend(_ note: Notification) {
        if clock.active { stop() }
        else if setup != nil && !saved { resetPicker() }
    }

    @objc private func updateScreen(_ note: Notification) {
        guard clock.active, let control else { return }
        guard let frame = NSScreen.main?.visibleFrame else { stop(); return }
        control.setFrameTopLeftPoint(NSPoint(x: frame.midX - control.frame.width / 2, y: frame.maxY - 16))
        if !control.isVisible { stop() }
    }

    private func resetPicker() {
        if let picker { SCContentSharingPicker.shared.remove(picker) }
        SCContentSharingPicker.shared.isActive = false
        picker = nil
        filter = nil
        source = nil
        consent = false
        choosing = false
    }

    func chooseSource() {
        guard foreground, !saved else { return }
        guard canUse() else { warning = "End screen assistance and Notes recording first."; return }
        resetPicker()
        warning = nil
        let observer = MeetingPicker { [weak self] request, selection, failed in
            guard let self, self.picker === request else { return }
            SCContentSharingPicker.shared.remove(request)
            self.picker = nil
            self.choosing = false
            guard let selection, !self.noteMode || selection.style == .display else {
                self.resetPicker()
                if failed { self.warning = MeetingIssue.source.rawValue }
                return
            }
            let name: String
            switch selection.style {
            case .window: name = "Window"
            case .application: name = "App"
            case .display: name = "Entire display"
            default: self.resetPicker(); self.warning = MeetingIssue.source.rawValue; return
            }
            self.filter = selection
            self.source = name
            if #available(macOS 15.2, *), selection.style != .display,
               let app = selection.includedWindows.first?.owningApplication ?? selection.includedApplications.first {
                self.source = name + " · " + app.applicationName
            }
            self.setup?.makeKeyAndOrderFront(nil)
            if !NSApp.isHidden { NSApp.activate() }
        }
        picker = observer
        choosing = true
        let shared = SCContentSharingPicker.shared
        var config = SCContentSharingPickerConfiguration()
        config.allowedPickerModes = noteMode ? [.singleDisplay] : [.singleWindow, .singleApplication, .singleDisplay]
        config.allowsChangingSelectedContent = false
        if let id = Bundle.main.bundleIdentifier { config.excludedBundleIDs = [id] }
        shared.defaultConfiguration = config
        shared.maximumStreamCount = 1
        shared.add(observer)
        shared.isActive = true
        shared.present()
    }

    func reveal() {
        guard foreground, saved else { return }
        guard let destination else {
            warning = "The recording has moved or changed. Check Movies → Luma Recordings."
            return
        }
        NSWorkspace.shared.activateFileViewerSelecting([destination])
    }

    func microphoneChanged() {
        needsMic = options.microphone && AVCaptureDevice.authorizationStatus(for: .audio) != .authorized
    }

    func allowMic() {
        guard foreground, !saved, options.microphone, let window = setup else { return }
        guard canUse() else { warning = "End screen assistance and Notes recording first."; return }
        choosing = true
        Task { @MainActor [weak self, weak window] in
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            guard let self, let window, self.setup === window else { return }
            self.choosing = false
            self.microphoneChanged()
            self.warning = granted ? nil : MeetingIssue.microphone.rawValue
        }
    }

    func close() { setup?.performClose(nil) }

    var canReview: Bool { saved && options.hasAudio && recordedFile != nil }

    func review() {
        guard foreground, canReview, let destination else { return }
        guard canUse() else { warning = "End screen assistance and Notes recording first."; return }
        guard let recordedFile, (try? LocalRecording(destination)) == recordedFile else {
            warning = "Choose an unchanged recording with audio, up to 64 MB, from Transcribe Recording in the Luma menu."
            return
        }
        close()
        transcribe(destination)
    }

    func start() {
        guard !saved, validName, let filter, let setup,
              options.canStart(foreground: foreground, selected: true, consent: consent, micAllowed: !needsMic)
        else { return }
        guard canUse() else { warning = "End screen assistance and Notes recording first."; return }
        if options.microphone {
            guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
                  AVCaptureDevice.default(for: .audio) != nil else {
                microphoneChanged()
                warning = MeetingIssue.microphone.rawValue
                consent = false
                return
            }
        }
        guard let screen = setup.screen, let (width, height) = MeetingOptions.pixels(filter.contentRect.size,
                        scale: CGFloat(filter.pointPixelScale)) else { warning = MeetingIssue.source.rawValue; return }
        let config = SCStreamConfiguration()
        config.width = options.video ? width : 2
        config.height = options.video ? height : 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: options.video ? 30 : 1)
        config.showsCursor = options.video
        config.capturesAudio = options.system
        config.excludesCurrentProcessAudio = true
        config.channelCount = options.video ? 2 : 1
        config.sampleRate = MeetingMix.rate
        config.captureMicrophone = options.microphone
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        let stamp = UUID()
        attempt = stamp
        warning = nil
        consent = false
        interrupted = false
        do {
            let pending = try RecordingDestination(stem: fileName, suffix: options.suffix)
            let destination = pending.writerURL
            try options.validate(destination)
            if options.video {
                let output = SCRecordingOutputConfiguration()
                output.outputURL = destination
                output.outputFileType = .mp4
                output.videoCodecType = .h264
                let movie = SCRecordingOutput(configuration: output, delegate: self)
                try stream.addRecordingOutput(movie)
                self.movie = movie
            } else {
                let sound = try MeetingAudio(url: destination, microphone: options.microphone) { [weak self] in
                    Task { @MainActor in
                        if let self, self.attempt == stamp { self.stop() }
                    }
                }
                try stream.addStreamOutput(sound, type: .audio, sampleHandlerQueue: sound.queue)
                if options.microphone {
                    try stream.addStreamOutput(sound, type: .microphone, sampleHandlerQueue: sound.queue)
                }
                self.sound = sound
            }
            output = pending
            take = target.flatMap { aimed in
                NoteTake.shared.open(aimed, media: destination, mime: options.video ? "video/mp4" : "audio/mp4",
                                     microphone: options.microphone, shared: options.system) { [weak self] now in
                    if self?.take?.id == now.id { self?.take = now }
                }
            }
        } catch {
            warning = (error as? MeetingIssue ?? .start).rawValue
            output = nil
            resetPicker()
            return
        }
        self.stream = stream
        clock.start()
        showControls(on: screen)
        guard control?.isVisible == true, !NSApp.isHidden, NSApp.isActive else {
            complete(false, issue: .start)
            return
        }
        setup.orderOut(nil)
        expireAfterDelay(stamp)
        let cancelStale: @MainActor @Sendable () -> Void = { [weak stream] in
            if let stream { Self.cancelCapture(stream) }
        }
        stream.startCapture { [weak self] error in
            Task { @MainActor in
                guard let self, self.attempt == stamp, !self.clock.streamEnded else {
                    if error == nil { cancelStale() }
                    return
                }
                if error != nil { self.complete(false, issue: .start); return }
                self.started = Date()
                if let take = self.take { NoteTake.shared.reserve(take) }
                if self.clock.started() { self.stopStream() }
                else { self.watchdog?.cancel() }
            }
        }
    }

    private func showControls(on screen: NSScreen) {
        let panel = NSPanel(contentViewController: NSHostingController(rootView: MeetingControls(recorder: self)))
        panel.styleMask = [.borderless, .nonactivatingPanel]
        panel.isReleasedWhenClosed = false
        panel.isRestorable = false
        panel.hidesOnDeactivate = false
        panel.canHide = false
        panel.isMovableByWindowBackground = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.title = "Luma recording"
        panel.delegate = self
        panel.isOpaque = false
        panel.backgroundColor = .clear
        let frame = screen.visibleFrame
        panel.setFrameTopLeftPoint(NSPoint(x: frame.midX - panel.frame.width / 2, y: frame.maxY - 16))
        panel.orderFrontRegardless()
        control = panel
        stopItem.isHidden = false
    }

    func finishBeforeQuit() -> Bool {
        guard clock.active else { return false }
        quitting = true
        stop()
        return true
    }

    @objc func stop() {
        guard clock.active else { return }
        if clock.requestStop() { stopStream() }
    }

    private func stopStream() {
        let stamp = attempt
        expireAfterDelay(stamp)
        stream?.stopCapture { [weak self] error in
            Task { @MainActor in
                guard let self, self.attempt == stamp else { return }
                self.ended(interrupted: error != nil)
            }
        }
    }

    private func ended(interrupted: Bool) {
        guard !clock.streamEnded else { return }
        self.interrupted = interrupted
        clock.streamFinished()
        let stamp = attempt
        expireAfterDelay(stamp)
        if let sound {
            sound.finish { [weak self] success in
                Task { @MainActor in
                    guard let self, self.attempt == stamp else { return }
                    self.outputEnded(success)
                }
            }
        }
        if clock.finished { complete(clock.saved == true) }
    }

    private func outputEnded(_ ok: Bool) {
        clock.outputFinished(ok)
        if clock.finished { complete(ok) }
        else { stop() }
    }

    private static func cancelCapture(_ stream: SCStream) {
        stream.stopCapture(completionHandler: nil)
    }

    private func expireAfterDelay(_ stamp: UUID) {
        watchdog?.cancel()
        watchdog = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
            guard let self, self.attempt == stamp else { return }
            if !self.clock.streamEnded {
                if let movie = self.movie { try? self.stream?.removeRecordingOutput(movie) }
                self.sound?.finish { _ in }
                if let stream = self.stream { Self.cancelCapture(stream) }
            }
            self.complete(false)
        }
    }

    private func complete(_ success: Bool, issue: MeetingIssue = .save) {
        attempt = UUID()
        watchdog?.cancel()
        watchdog = nil
        self.stream = nil
        let audioOnly = sound != nil
        sound = nil
        movie = nil
        clock = MeetingLifecycle()
        stopItem.isHidden = true
        control?.orderOut(nil)
        control = nil
        resetPicker()
        let committed = success ? try? output?.finish() : nil
        if #available(macOS 26, *), let destination = committed, options.hasAudio {
            recordedFile = try? LocalRecording(destination)
        }
        saved = committed != nil
        if let held = take {
            if let committed {
                // The coordinator makes the transcript of a take, and the file leaves this Mac once the note has it.
                recordedFile = nil
                NoteTake.shared.stopped(held, file: committed, duration: Date().timeIntervalSince(started))
            } else {
                NoteTake.shared.leave(held)
                take = nil
            }
        }
        if !saved {
            let reason = audioOnly && issue == .save ? MeetingIssue.audio : issue
            warning = reason.rawValue + " Check the In progress folders in Movies → Luma Recordings for partial files."
            output = nil
        } else if interrupted {
            warning = "Capture ended outside Luma. Check the recording before using it."
        }
        if quitting { NSApp.reply(toApplicationShouldTerminate: true); return }
        if !NSApp.isHidden { setup?.orderFrontRegardless() }
    }
}

@available(macOS 15, *)
extension MeetingRecorder: SCRecordingOutputDelegate, SCStreamDelegate {
    nonisolated func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
        Task { @MainActor in if movie === recordingOutput { outputEnded(true) } }
    }

    nonisolated func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) {
        Task { @MainActor in if movie === recordingOutput { outputEnded(false) } }
    }

    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        Task { @MainActor in if self.stream === stream { ended(interrupted: true) } }
    }

    @available(macOS 15.2, *)
    nonisolated func streamDidBecomeInactive(_ stream: SCStream) {
        Task { @MainActor in if self.stream === stream { stop() } }
    }
}

@available(macOS 15, *)
private struct MeetingControls: View {
    @ObservedObject var recorder: MeetingRecorder
    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: "record.circle.fill").font(.title2).foregroundStyle(.red)
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    switch recorder.clock.phase {
                    case .starting: Text("Starting…")
                    case .recording:
                        Text("Recording")
                        Text(recorder.started, style: .timer).monospacedDigit().frame(width: 65, alignment: .leading)
                    default: Text("Finishing…")
                    }
                }.font(.headline)
                Text(recorder.options.summary).font(.caption)
            }.frame(width: 170, alignment: .leading)
            Button("Stop", systemImage: "stop.fill") { recorder.stop() }
                .buttonStyle(.borderedProminent).tint(.red)
                .accessibilityLabel("Stop recording")
                .disabled(recorder.clock.phase == .stopping)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(.thickMaterial, in: RoundedRectangle(cornerRadius: 17))
        .fixedSize()
    }
}

@available(macOS 15, *)
private struct MeetingSetup: View {
    @ObservedObject var recorder: MeetingRecorder

    private var settings: some View {
        VStack(alignment: .leading, spacing: 15) {
            Text("Choose what to record").font(.title2.bold())
            VStack(alignment: .leading, spacing: 12) {
                Toggle("Screen video", isOn: $recorder.options.video)
                Toggle("System audio", isOn: $recorder.options.system)
                Toggle("Microphone", isOn: $recorder.options.microphone)
                    .onChange(of: recorder.options.microphone) { _, _ in recorder.microphoneChanged() }
            }
            .toggleStyle(.switch).controlSize(.small)
            .padding(14).background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
            if recorder.needsMic {
                Button("Allow Microphone…") { recorder.allowMic() }
            }
            if !recorder.options.valid {
                Text("Select video or system audio. For microphone-only recording, use Notes.")
            } else {
                Text(recorder.options.video
                    ? "Save an MP4. A whole display can include private windows and notifications."
                    : "Save an audio-only M4A. Use the macOS picker to choose the source. No video is saved.")
                if recorder.options.system {
                    Text("System audio may include other sounds from the app or display. Use headphones to reduce echo.")
                }
            }
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 10) {
                GridRow {
                    Button("Choose Source…") { recorder.chooseSource() }
                    Text(recorder.source ?? (recorder.noteMode ? "Entire display" : "Window, app or display")).lineLimit(1)
                }
                GridRow {
                    Text("Save as")
                    HStack(spacing: 4) {
                        TextField("Recording name", text: $recorder.fileName)
                            .accessibilityLabel("Recording name")
                        Text("." + recorder.options.suffix).foregroundStyle(.secondary)
                    }
                }
            }.disabled(!recorder.options.valid)
            if !recorder.validName {
                Text("Enter a short filename without slashes, colons or a leading dot.")
            }
            Label("This Mac → Movies → Luma Recordings", systemImage: "folder")
            Divider()
            Text("Luma saves locally as you record, even when you switch apps. Use the floating Stop button or the Luma menu to finish. Hiding Luma stops the recording.")
                .foregroundStyle(.secondary)
            Toggle("I have permission from everyone being recorded.", isOn: $recorder.consent)
                .disabled(recorder.source == nil || !recorder.validName || recorder.needsMic)
        }
        .fixedSize(horizontal: false, vertical: true)
        .disabled(recorder.choosing)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if recorder.saved {
                if recorder.noteMode, recorder.take == nil {
                    Text("In Notes, type /Add saved recording and choose the file from Movies → Luma Recordings. Notes accepts files up to 32 MiB.")
                        .foregroundStyle(.secondary)
                }
                if recorder.take?.state == .saved {
                    Label("Saved to note", systemImage: "checkmark.circle.fill").font(.title2.bold())
                } else {
                Label("Recording saved", systemImage: "checkmark.circle.fill").font(.title2.bold())
                Text(recorder.destination?.lastPathComponent ?? "Saved on this Mac").lineLimit(2)
                Button("Show in Finder", systemImage: "folder") { recorder.reveal() }
                }
                if let take = recorder.take, take.state != .saved {
                    Text(take.line).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    if take.state == .failed {
                        Button("Try Again") { recorder.retryTake() }
                    }
                }
                if recorder.take == nil {
                if #available(macOS 26, *), recorder.canReview {
                    Text("Review the audio on this Mac. Choose a language and confirm permission before transcription.")
                        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                } else if #available(macOS 26, *), recorder.options.hasAudio {
                    Text("For transcription, choose a local recording up to 64 MB in the Luma menu.")
                        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                }
            } else { settings }
            if let warning = recorder.warning {
                Label(warning, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button(recorder.closeTitle) { recorder.close() }.keyboardShortcut(.cancelAction)
                if recorder.saved {
                    if #available(macOS 26, *), recorder.canReview {
                        Button("Review for Transcription…") { recorder.review() }.buttonStyle(.borderedProminent)
                    }
                } else {
                    Button("Start Recording") { recorder.start() }
                        .buttonStyle(.borderedProminent)
                        .disabled(!recorder.options.valid || recorder.needsMic || !recorder.consent ||
                            recorder.source == nil || !recorder.validName || recorder.choosing)
                }
            }
        }.frame(width: 408).padding(24)
    }
}
#endif
