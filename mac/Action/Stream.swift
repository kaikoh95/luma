// The live picture of the screen: H.264 from this Mac's own encoder, only when something changed, for the hub to send
// over the direct line. The capture configuration and the encoder are adapted from Pact's WindowStream.swift and
// Live.swift. From Pact, Apache-2.0.
//
// stdin takes one command on each line: {"op":"key"}, {"op":"rate","bits":n}. When it closes, the helper ends.
// stdout carries records: four bytes of length, one byte of flags, the payload. 1: a whole picture. 0: a change to the
// one before. 2: nothing is new and the screen may still be shown. The exit code says why the screen may not.
import AppKit
import CoreMedia
import CoreVideo
import ScreenCaptureKit
import VideoToolbox

final class LiveStream: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    static let longest = 1920, rate = 15, startBits = 1_000_000
    static let whole: UInt8 = 1, change: UInt8 = 0, still: UInt8 = 2

    // Everything below is touched on this queue alone.
    private let queue = DispatchQueue(label: "luma.stream")
    private let id: CGDirectDisplayID
    private let bounds: CGRect
    private var stream: SCStream?
    private var session: VTCompressionSession?
    private var last: CVPixelBuffer?
    private var count: Int64 = 0
    private var wantsWhole = true
    private var bits = LiveStream.startBits
    private var quiet: DispatchSourceTimer?
    private var sentAt = Date.distantPast

    private let view: ScreenView
    private let area: CGRect

    init(view: ScreenView = ScreenView(), place: Screens.Place) {
        self.view = view
        id = place.display
        area = place.area
        bounds = CGDisplayBounds(id)
    }

    /// Even numbers, no more than `longest` on the long side and no more than the display's own pixels.
    static func size(points: CGSize, scale: CGFloat, longest: Int = LiveStream.longest) -> (width: Int, height: Int) {
        let wide = points.width * scale, high = points.height * scale
        let factor = min(1, CGFloat(longest) / max(wide, high, 1))
        return (max(2, Int((wide * factor).rounded()) & ~1), max(2, Int((high * factor).rounded()) & ~1))
    }

    static func record(_ flags: UInt8, _ payload: Data = Data()) -> Data {
        var out = Data()
        withUnsafeBytes(of: UInt32(payload.count + 1).bigEndian) { out.append(contentsOf: $0) }
        out.append(flags)
        out.append(payload)
        return out
    }

    /// Ends the helper where the screen may no longer be shown.
    private func verify() {
        // A window that closed, or moved and so shows other places, ends this stream; the hub starts the next one.
        if view.window != nil {
            guard let place = try? Screens.place(view) else { exit(6) }
            guard place.display == id, place.area == area else { exit(5) }
        }
        do {
            try ShareDisplay.verify(id, bounds: bounds)
            guard CGPreflightScreenCaptureAccess() else { throw ShareDisplay.capture }
        } catch {
            exit(3)
        }
    }

    func start() async throws {
        queue.sync { verify() }
        let all = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = all.displays.first(where: { $0.displayID == id }) else { throw ShareDisplay.inactive }
        let mode = CGDisplayCopyDisplayMode(id)
        let scale = mode.map { CGFloat($0.pixelWidth) / max(1, CGFloat($0.width)) } ?? 1
        let size = Self.size(points: area.size, scale: scale)
        let configuration = SCStreamConfiguration()
        configuration.width = size.width
        configuration.height = size.height
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(Self.rate))
        configuration.queueDepth = 5
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        configuration.showsCursor = view.pointer != false
        if area != bounds { configuration.sourceRect = Screens.source(area, in: bounds) }
        try queue.sync { try makeEncoder(width: size.width, height: size.height) }
        let made = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration,
                            delegate: self)
        try made.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try await made.startCapture()
        queue.sync {
            stream = made
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now() + 0.5, repeating: 0.5)
            timer.setEventHandler { [weak self] in self?.tick() }
            timer.resume()
            quiet = timer
        }
    }

    private func makeEncoder(width: Int, height: Int) throws {
        var made: VTCompressionSession?
        let low = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true] as CFDictionary
        VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height),
                                   codecType: kCMVideoCodecType_H264, encoderSpecification: low,
                                   imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil,
                                   refcon: nil, compressionSessionOut: &made)
        guard let made else { throw ShareDisplay.capture }
        let settings: [CFString: Any] = [
            kVTCompressionPropertyKey_RealTime: true,
            kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel,
            kVTCompressionPropertyKey_AllowFrameReordering: false,
            kVTCompressionPropertyKey_ExpectedFrameRate: Self.rate,
            kVTCompressionPropertyKey_AverageBitRate: bits,
            kVTCompressionPropertyKey_MaxKeyFrameInterval: 100_000, // a whole one only when asked
        ]
        VTSessionSetProperties(made, propertyDictionary: settings as CFDictionary)
        session = made
    }

    /// With nothing new for a while, says that the picture still stands, or gives a whole one that was asked for.
    private func tick() {
        verify()
        guard Date().timeIntervalSince(sentAt) >= 0.5 else { return }
        if wantsWhole, let last { return encode(last) }
        write(Self.record(Self.still))
    }

    private func write(_ record: Data) {
        do {
            try FileHandle.standardOutput.write(contentsOf: record)
        } catch {
            exit(0)
        }
    }

    private func encode(_ picture: CVPixelBuffer) {
        guard let session else { return }
        count += 1
        sentAt = Date()
        let options = wantsWhole ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        wantsWhole = false
        VTCompressionSessionEncodeFrame(session, imageBuffer: picture,
                                        presentationTimeStamp: CMTime(value: count, timescale: CMTimeScale(Self.rate)),
                                        duration: .invalid, frameProperties: options,
                                        infoFlagsOut: nil) { [weak self] status, _, sample in
            guard status == noErr, let self, let sample, let made = Self.annexB(sample) else { return }
            self.queue.async { self.write(Self.record(made.whole ? Self.whole : Self.change, made.data)) }
        }
    }

    /// Start codes in front of each unit, the two parameter sets in front of a whole picture, and no SEI.
    private static func annexB(_ sample: CMSampleBuffer) -> (data: Data, whole: Bool)? {
        guard let block = CMSampleBufferGetDataBuffer(sample) else { return nil }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
        let whole = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
        let mark = Data([0, 0, 0, 1])
        var out = Data()
        if whole, let format = CMSampleBufferGetFormatDescription(sample) {
            for index in 0..<2 {
                var set: UnsafePointer<UInt8>?, size = 0
                CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index,
                    parameterSetPointerOut: &set, parameterSetSizeOut: &size, parameterSetCountOut: nil,
                    nalUnitHeaderLengthOut: nil)
                guard let set else { return nil }
                out += mark + Data(bytes: set, count: size)
            }
        }
        let total = CMBlockBufferGetDataLength(block)
        var bytes = Data(count: total)
        bytes.withUnsafeMutableBytes {
            _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: total, destination: $0.baseAddress!)
        }
        var at = 0
        while at + 4 < total {
            let size = bytes[at..<at + 4].reduce(0) { $0 << 8 | Int($1) }
            guard size > 0, at + 4 + size <= total else { return nil }
            if bytes[at + 4] & 31 != 6 { out += mark + bytes[(at + 4)..<(at + 4 + size)] }
            at += 4 + size
        }
        return (out, whole)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        let attachments = (CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false)
            as? [[SCStreamFrameInfo: Any]])?.first
        let status = (attachments?[.status] as? Int).flatMap(SCFrameStatus.init(rawValue:))
        guard status == .complete || status == .started, let picture = buffer.imageBuffer else { return }
        verify()
        last = picture
        encode(picture)
    }

    func stream(_ stream: SCStream, didStopWithError error: any Error) { exit(4) }

    private func take(_ line: String) {
        struct Command: Decodable { let op: String; let bits: Int? }
        guard let command = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) else { return }
        queue.async { [self] in
            if command.op == "key" { wantsWhole = true }
            if command.op == "rate", let next = command.bits, (100_000...8_000_000).contains(next), let session {
                bits = next
                VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: next as CFNumber)
            }
        }
    }

    static func run(_ view: ScreenView) async throws {
        let live = LiveStream(view: view, place: try Screens.place(view))
        try await live.start()
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            Thread.detachNewThread {
                while let line = readLine(strippingNewline: true) { live.take(line) }
                done.resume()
            }
        }
        live.queue.sync { live.quiet?.cancel() }
        try? await live.stream?.stopCapture()
    }
}
