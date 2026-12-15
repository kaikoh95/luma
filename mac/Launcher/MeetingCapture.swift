import AppKit
import AVFoundation
import ScreenCaptureKit

struct MeetingOptions: Equatable {
    var video = true
    var system = false
    var microphone = false
    var valid: Bool { video || system }
    var hasAudio: Bool { system || microphone }
    var suffix: String { video ? "mp4" : "m4a" }
    var summary: String {
        [video ? "Screen" : nil, system ? "System audio" : nil, microphone ? "Mic" : nil]
            .compactMap { $0 }.joined(separator: " · ")
    }

    func canStart(foreground: Bool, selected: Bool, consent: Bool, micAllowed: Bool) -> Bool {
        foreground && selected && consent && valid && (!microphone || micAllowed)
    }

    static func pixels(_ size: CGSize, scale: CGFloat) -> (Int, Int)? {
        guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0,
              scale.isFinite, scale > 0 else { return nil }
        let ratio = min(scale, 1920 / max(size.width, size.height))
        func dimension(_ length: CGFloat) -> Int { max(2, Int(length * ratio) / 2 * 2) }
        return (dimension(size.width), dimension(size.height))
    }

    // The save panel grants a location, never permission to replace a file.
    // Recheck after the picker and microphone dialogs, just before recording.
    func validate(_ url: URL) throws {
        let name = url.lastPathComponent
        guard LocalRecording.allows(url), url.pathExtension.lowercased() == suffix,
              !name.hasPrefix("."), !name.contains("/") else { throw MeetingIssue.location }
        var parent = url.deletingLastPathComponent()
        let fd = open(parent.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY)
        guard fd >= 0 else { throw MeetingIssue.location }
        defer { close(fd) }
        parent.removeAllCachedResourceValues()
        var fs = statfs(), file = stat()
        guard fstatfs(fd, &fs) == 0, fs.f_flags & UInt32(MNT_LOCAL) != 0,
              let attributes = try? parent.resourceValues(forKeys: [.isUbiquitousItemKey]),
              attributes.isUbiquitousItem != true else { throw MeetingIssue.location }
        guard fstatat(fd, name, &file, AT_SYMLINK_NOFOLLOW) != 0 else { throw MeetingIssue.exists }
        guard errno == ENOENT else { throw MeetingIssue.location }
    }
}

enum MeetingIssue: String, LocalizedError {
    case location = "Choose a new file in a local folder on this Mac, outside shared or cloud storage."
    case exists = "Choose a new name. Luma won’t replace an existing recording."
    case source = "The selected source is unavailable. Choose a window, app or display again."
    case microphone = "Allow microphone access in System Settings or turn off Microphone here."
    case audio = "Couldn’t save the selected audio. Check the source, microphone and available space."
    case start = "Couldn’t start recording. Check your selection, macOS permissions and free space."
    case save = "Recording didn’t finish normally. Check the file and available space before trying again."
    var errorDescription: String? { rawValue }
}

// A short shared timeline for the two independently delivered tracks. Write
// only samples older than the jitter window. Bound both memory and work per
// callback, even if a disconnected input returns a broken timestamp.
struct MeetingMix {
    static let rate = 48_000
    private let delay = rate / 4
    private var ring = [Float](repeating: 0, count: rate)
    private var origin: Double?
    private var written = 0, end = 0

    mutating func add(_ samples: UnsafeBufferPointer<Float>, at time: Double,
                      write: (UnsafeBufferPointer<Float>) throws -> Void) throws {
        guard time.isFinite, samples.count <= Self.rate / 2 else { throw MeetingIssue.audio }
        if origin == nil { origin = time }
        let stamp = (time - (origin ?? time)) * Double(Self.rate)
        guard stamp >= Double(written - Self.rate * 3), stamp <= Double(end + Self.rate * 3) else {
            throw MeetingIssue.audio
        }
        let start = Int(stamp.rounded()), next = start + samples.count
        try flush(to: start - delay, write: write)
        for i in samples.indices where start + i >= written {
            ring[(start + i) % ring.count] += samples[i]
        }
        end = max(end, next)
    }

    private mutating func flush(to until: Int, write: (UnsafeBufferPointer<Float>) throws -> Void) throws {
        while written < until {
            let offset = written % ring.count, count = min(until - written, ring.count - offset, 4096)
            try ring.withUnsafeMutableBufferPointer { buffer in
                let block = UnsafeMutableBufferPointer(rebasing: buffer[offset..<(offset + count)])
                for i in block.indices { block[i] = min(1, max(-1, block[i])) }
                try write(UnsafeBufferPointer(block))
                block.update(repeating: 0)
            }
            written += count
        }
    }

    mutating func finish(write: (UnsafeBufferPointer<Float>) throws -> Void) throws {
        guard end > 0 else { throw MeetingIssue.audio }
        try flush(to: end, write: write)
    }
}

#if compiler(>=6.0)
@available(macOS 15, *)
final class MeetingAudio: NSObject, SCStreamOutput {
    // No screen output or video writer is attached in audio-only mode.
    let queue = DispatchQueue(label: "local.luma.meeting.audio", qos: .userInitiated)
    private let failed: () -> Void
    private var mix = MeetingMix()
    private var file: AVAudioFile?
    private let output: AVAudioPCMBuffer
    private var system, mic: AVAudioConverter?
    private var received = Set<SCStreamOutputType>()
    private let needsMic: Bool

    init(url: URL, microphone: Bool, failed: @escaping () -> Void) throws {
        self.failed = failed
        needsMic = microphone
        let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: MeetingMix.rate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64_000]
        let audio = try AVAudioFile(forWriting: url, settings: settings)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: 4096),
              buffer.floatChannelData != nil else { throw MeetingIssue.audio }
        file = audio
        output = buffer
    }

    private func write(_ samples: UnsafeBufferPointer<Float>) throws {
        guard let file, let dest = output.floatChannelData?[0], let source = samples.baseAddress else {
            throw MeetingIssue.audio
        }
        output.frameLength = AVAudioFrameCount(samples.count)
        dest.update(from: source, count: samples.count)
        try file.write(from: output)
    }

    private func converted(_ sample: CMSampleBuffer, microphone: Bool) throws -> AVAudioPCMBuffer {
        let count = sample.numSamples
        guard let description = sample.formatDescription, count > 0, count <= 48_000 else { throw MeetingIssue.audio }
        let format = AVAudioFormat(cmAudioFormatDescription: description)
        guard (8_000...192_000).contains(format.sampleRate), (1...8).contains(format.channelCount),
              let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else {
            throw MeetingIssue.audio
        }
        pcm.frameLength = pcm.frameCapacity
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(count),
            into: pcm.mutableAudioBufferList) == noErr else { throw MeetingIssue.audio }
        if format == output.format { return pcm }
        var existing = microphone ? mic : system
        if existing?.inputFormat != format {
            existing = AVAudioConverter(from: format, to: output.format)
            if microphone { mic = existing } else { system = existing }
        }
        let frames = ceil(Double(count) * output.format.sampleRate / format.sampleRate)
        guard let converter = existing, frames <= Double(MeetingMix.rate / 2),
              let result = AVAudioPCMBuffer(pcmFormat: output.format, frameCapacity: AVAudioFrameCount(frames) + 128)
        else { throw MeetingIssue.audio }
        var supplied = false, issue: NSError?
        let status = converter.convert(to: result, error: &issue) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return pcm
        }
        guard issue == nil, status != .error else { throw MeetingIssue.audio }
        return result
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard file != nil, sample.isValid, sample.dataReadiness == .ready,
              type == .audio || (needsMic && type == .microphone) else { return }
        do {
            let pcm = try converted(sample, microphone: type == .microphone)
            guard let data = pcm.floatChannelData?[0], pcm.frameLength > 0 else { return }
            received.insert(type)
            try mix.add(UnsafeBufferPointer(start: data, count: Int(pcm.frameLength)),
                        at: sample.presentationTimeStamp.seconds, write: write)
        } catch {
            file?.close()
            file = nil
            failed()
        }
    }

    func finish(_ done: @escaping (Bool) -> Void) {
        queue.async {
            var ok = false
            do {
                try self.mix.finish(write: self.write)
                ok = self.file != nil && self.received.contains(.audio) &&
                     (!self.needsMic || self.received.contains(.microphone))
            } catch {}
            self.file?.close()
            self.file = nil
            done(ok)
        }
    }
}
#endif
