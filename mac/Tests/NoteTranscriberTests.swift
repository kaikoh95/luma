import Foundation

// No window, pasteboard, microphone, speech service, installed locales or audio
// are used. The fixture is inert data and never reaches a decoder.
@main
struct NoteTranscriberTests {
    static func rejects(_ issue: RecordingIssue, _ operation: () throws -> Void) {
        do {
            try operation()
            fatalError("Unexpectedly accepted \(issue)")
        } catch {
            precondition(error as? RecordingIssue == issue)
        }
    }

    static func rejectsExport(_ issue: TranscriptExport, _ operation: () throws -> Void) {
        do {
            try operation()
            fatalError("Unexpectedly accepted transcript export")
        } catch {
            precondition(error as? TranscriptExport == issue && error.localizedDescription == issue.rawValue)
        }
    }

    static func checkExport(in directory: URL) throws {
        let manager = FileManager.default
        let output = directory.appendingPathComponent("Reviewed.txt")
        let local = directory.appendingPathComponent("Shortcut")
        let linked = directory.appendingPathComponent("Existing.txt")
        try manager.createSymbolicLink(at: local, withDestinationURL: directory)
        try manager.createSymbolicLink(at: linked, withDestinationURL: output)
        for url in [local.appendingPathComponent("Other.txt"), directory.appendingPathComponent("Other.rtf"),
                    directory.appendingPathComponent(".hidden.txt"), URL(string: "file://host/f.txt")!,
                    URL(string: "file:///Users/Test/Library/CloudStorage/Demo/f.txt")!,
                    URL(string: "file:///Users/Test/Library/Mobile%20Documents/Demo/f.txt")!] {
            rejectsExport(.location) { try TranscriptExport.write("text", to: url) }
        }
        rejectsExport(.exists) { try TranscriptExport.write("text", to: linked) }
        rejectsExport(.empty) { try TranscriptExport.write("   \n", to: output) }
        let full = String(repeating: "🎉", count: LocalRecording.maxText / 4)
        rejectsExport(.length) { try TranscriptExport.write(full + "!", to: output) }
        try TranscriptExport.check(full)
        try TranscriptExport.validate(output)
        precondition(!manager.fileExists(atPath: output.path))
        let edited = "  cafe\u{301} · 你好 🎧\r\n" + String(repeating: "meeting ", count: 25_000) + " \n"
        try TranscriptExport.write(edited, to: output)
        rejectsExport(.exists) { try TranscriptExport.write("replacement", to: output) }
        let saved = try Data(contentsOf: output)
        precondition(saved == Data(edited.utf8))
        var info = stat()
        precondition(lstat(output.path, &info) == 0 && info.st_mode & 0o777 == 0o600)
    }

    @MainActor
    static func main() async throws {
        for input in ["https://example.invalid/f.m4a", "smb://share/f.m4a", "file://host/f.m4a",
                      "file:////host/share.m4a", "file:///f.m4a?x", "file:///f.m4a#x", "file:///folder/",
                      "file:///Users/Test/Library/CloudStorage/Storage/f.m4a",
                      "file:///Users/Test/Library/Mobile%20Documents/Cloud/f.m4a"] {
            precondition(!LocalRecording.allows(URL(string: input)!))
        }
        let manager = FileManager.default
        let directory = URL(fileURLWithPath: manager.currentDirectoryPath)
            .appendingPathComponent("transcription-tests-\(UUID().uuidString)", isDirectory: true)
        try manager.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? manager.removeItem(at: directory) }
        let url = directory.appendingPathComponent("synthetic.m4a")
        rejects(.local) { _ = try LocalRecording(directory) }
        try Data().write(to: url)
        rejects(.format) { _ = try LocalRecording(url) }
        try Data("fixture".utf8).write(to: url)
        let file = try LocalRecording(url)
        let unchanged = try LocalRecording(url)
        precondition(file == unchanged)
        let link = directory.appendingPathComponent("shortcut.m4a")
        try manager.createSymbolicLink(at: link, withDestinationURL: url)
        rejects(.local) { _ = try LocalRecording(link) }
        try Data("another".utf8).write(to: url, options: .atomic)
        let replacement = try LocalRecording(url)
        precondition(file != replacement)
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(LocalRecording.maxBytes + 1))
        try handle.close()
        rejects(.length) { _ = try LocalRecording(url) }

        try LocalRecording.checkAudio(frames: 7_200 * 48_000, rate: 48_000, channels: 2)
        rejects(.length) { try LocalRecording.checkAudio(frames: 7_200 * 48_000 + 1, rate: 48_000, channels: 1) }
        rejects(.format) { try LocalRecording.checkAudio(frames: 0, rate: 48_000, channels: 1) }
        rejects(.format) { try LocalRecording.checkAudio(frames: 24, rate: .nan, channels: 1) }
        rejects(.format) { try LocalRecording.checkAudio(frames: 24, rate: 48_000, channels: 10) }

        let text = "A 🎉 and café"
        precondition(LocalRecording.copyText(text, selection: .init(location: 2, length: 2)) == "🎉")
        precondition(LocalRecording.copyText(text, selection: .init(location: 2, length: 0)) == text)
        precondition(LocalRecording.copyText(text, selection: .init(location: 3, length: 1)) == nil)
        precondition(LocalRecording.copyText("e\u{301}", selection: .init(location: 0, length: 1)) == nil)
        precondition(LocalRecording.copyText(text, selection: .init(location: 40, length: 0)) == nil)
        precondition(LocalRecording.copyText("", selection: .init()) == nil)
        let huge = String(repeating: "é", count: LocalRecording.maxText / 2 + 1)
        precondition(LocalRecording.copyText(huge, selection: .init()) == nil)
        precondition(LocalRecording.copyText(huge, selection: .init(location: 0, length: 2)) == "éé")
        precondition(LocalRecording.copyText(huge, selection: .init(location: 0, length: (huge as NSString).length)) == nil)
        precondition(LocalRecording.copyText(text, selection: .init(location: NSNotFound, length: 1)) == nil)
        let units = (String(repeating: "🎧", count: 80_000) as NSString).length
        precondition(TranscriptSize(total: units, selected: 0).hint.contains("4,500"))
        precondition(TranscriptSize(total: units + 1, selected: 0).hint.contains("160,000"))
        precondition(TranscriptSize(total: units + 2, selected: units + 1).hint.contains("160,000"))
        precondition(TranscriptSize(total: units + 1, selected: 4_500).hint.contains("Paste"))
        precondition(TranscriptSize(total: units + 1, selected: 4_501).hint.contains("4,500"))
        try checkExport(in: directory)

        #if compiler(>=6.2)
        if #available(macOS 26, *) {
            let job = RecordingJob(), language = Locale(identifier: "en-US")
            job.offer(file, [language])
            job.start { _, _ in fatalError("Missing permission") }
            precondition(job.phase == .ready)
            job.confirmed = true
            job.language = Locale(identifier: "fr-FR")
            job.start { _, _ in fatalError("Unsupported language") }
            precondition(job.phase == .ready)
            job.language = language
            let (events, sender) = AsyncStream<String>.makeStream()
            job.start { selected, locale in
                defer { sender.finish() }
                precondition(selected == file && locale == language)
                sender.yield("started")
                do { try await Task.sleep(for: .seconds(5)) }
                catch { sender.yield("cancelled") }
                return "Stale result"
            }
            job.start { _, _ in fatalError("Duplicate submission") }
            var iterator = events.makeAsyncIterator()
            let started = await iterator.next()
            precondition(started == "started" && job.phase == .working)
            job.cancel()
            let cancelled = await iterator.next()
            precondition(cancelled == "cancelled")
            await Task.yield()
            precondition(job.phase == .closed)
            job.start { _, _ in fatalError("Closed job") }
            precondition(job.phase == .closed)
        }
        #endif
        print("PASS On-device transcription · local files, UTF-8 export, selection, limits, consent and cancellation")
    }
}
