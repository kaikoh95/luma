import Foundation

// No screen, microphone, windows, application or real user files. Exercise
// the consent, stop ordering, file boundaries and mono mix with fixture data.
@main
private struct MeetingTests {
    static func main() throws {
        try policy()
        try localSaving()
        lifecycle()
        try mixing()
        print("PASS Meeting consent, private incremental saves, exclusive naming, stop ordering and bounded audio mixing")
    }

    static func expect(_ error: MeetingIssue, _ work: () throws -> Void) {
        do { try work(); preconditionFailure("Expected refusal") }
        catch let issue as MeetingIssue { precondition(error == issue) }
        catch { preconditionFailure("Unexpected error") }
    }

    static func policy() throws {
        var options = MeetingOptions()
        precondition(options.video && !options.system && !options.microphone && !options.hasAudio)
        precondition(MeetingOptions(video: true, system: true, microphone: false).hasAudio)
        precondition(MeetingOptions(video: true, system: false, microphone: true).hasAudio)
        precondition(options.summary == "Screen" && options.suffix == "mp4")
        func ready(_ foreground: Bool = true, _ source: Bool = true, _ consent: Bool = true, _ mic: Bool = false) -> Bool {
            options.canStart(foreground: foreground, selected: source, consent: consent, micAllowed: mic)
        }
        precondition(ready() && !ready(false) && !ready(true, false) && !ready(true, true, false))
        options.video = false
        options.microphone = true
        precondition(!ready(true, true, true, true))
        options.system = true
        precondition(!ready() && ready(true, true, true, true))
        precondition(options.suffix == "m4a" && options.summary == "System audio · Mic")
        options.microphone = false
        precondition(ready())
        let landscape = MeetingOptions.pixels(CGSize(width: 2560, height: 1440), scale: 2)
        precondition(landscape?.0 == 1920 && landscape?.1 == 1080)
        let portrait = MeetingOptions.pixels(CGSize(width: 511, height: 875), scale: 1)
        precondition(portrait?.0 == 510 && portrait?.1 == 874)
        precondition(MeetingOptions.pixels(.zero, scale: 1) == nil)
        precondition(MeetingOptions.pixels(CGSize(width: 10, height: 20), scale: .infinity) == nil)

        let fm = FileManager.default
        let root = URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: root) }
        let audio = root.appendingPathComponent("Meeting.m4a")
        try options.validate(audio)
        precondition(!fm.fileExists(atPath: audio.path))
        let present = Data("fixture".utf8)
        try present.write(to: audio)
        expect(.exists) { try options.validate(audio) }
        let file = try Data(contentsOf: audio)
        precondition(file == present)
        let alias = root.appendingPathComponent("linked.m4a")
        try fm.createSymbolicLink(at: alias, withDestinationURL: audio)
        expect(.exists) { try options.validate(alias) }
        let other = root.appendingPathComponent("alias", isDirectory: true)
        try fm.createSymbolicLink(at: other, withDestinationURL: root)
        expect(.location) { try options.validate(other.appendingPathComponent("new.m4a")) }
        expect(.location) { try options.validate(root.appendingPathComponent(".hidden.m4a")) }
        expect(.location) { try options.validate(URL(string: "https://fixture.invalid/a.m4a")!) }
        let movie = root.appendingPathComponent("Demo.mp4")
        expect(.location) { try options.validate(movie) }
        options.video = true
        try options.validate(movie)
        expect(.location) { try options.validate(audio) }
    }

    static func localSaving() throws {
        let fm = FileManager.default, data = Data("first".utf8)
        let home = URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: home) }
        let movies = home.appendingPathComponent("Movies", isDirectory: true)
        let base = movies.appendingPathComponent("Luma Recordings", isDirectory: true)
        let name = RecordingDestination.datedName()
        precondition(name.range(of: #"^Luma [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}\.[0-9]{2}\.[0-9]{2}$"#,
                                options: .regularExpression) != nil)
        func prepare() throws -> RecordingDestination {
            try RecordingDestination(stem: name, suffix: "mp4", home: home)
        }
        for bad in ["", ".hidden", "../escape", "a:b", "a\\b", "\nunsafe", "trailing ",
                    "invisible\u{202e}", String(repeating: "界", count: 54)] {
            precondition(!RecordingDestination.validName(bad))
        }
        precondition(RecordingDestination.validName("Team review · 週一"))
        expect(.location) { _ = try RecordingDestination(stem: name, suffix: "../mp4", home: home) }
        expect(.location) { _ = try RecordingDestination(stem: name, suffix: "mp4",
            home: home.appendingPathComponent("Library/CloudStorage/Fake", isDirectory: true)) }
        precondition(!fm.fileExists(atPath: movies.path))
        try fm.createSymbolicLink(at: movies, withDestinationURL: home)
        expect(.location) { _ = try prepare() }
        try fm.removeItem(at: movies)

        let first = try prepare(), second = try prepare()
        precondition(first.writerURL != second.writerURL)
        precondition(first.writerURL.deletingLastPathComponent().deletingLastPathComponent().path == base.path)
        let privateMode = try fm.attributesOfItem(atPath: base.path)[.posixPermissions] as? Int
        precondition(privateMode == 0o700)
        try MeetingOptions().validate(first.writerURL)
        let firstName = base.appendingPathComponent(name + ".mp4")
        try data.write(to: first.writerURL)
        let identity = try fm.attributesOfItem(atPath: first.writerURL.path)[.systemFileNumber] as? NSNumber
        precondition(!fm.fileExists(atPath: firstName.path))
        let firstResult = try first.finish()
        precondition(firstResult == firstName && first.savedURL == firstResult)
        precondition(!fm.fileExists(atPath: first.writerURL.deletingLastPathComponent().path))
        let savedMode = try fm.attributesOfItem(atPath: firstName.path)[.posixPermissions] as? Int
        precondition(savedMode == 0o600)
        let finalIdentity = try fm.attributesOfItem(atPath: firstName.path)[.systemFileNumber] as? NSNumber
        precondition(identity != nil && finalIdentity == identity)
        expect(.location) { _ = try first.finish() }
        let alias = base.appendingPathComponent(name + " (2).mp4")
        try fm.createSymbolicLink(at: alias, withDestinationURL: firstName)
        try Data("second".utf8).write(to: second.writerURL)
        let secondResult = try second.finish()
        precondition(secondResult.lastPathComponent == name + " (3).mp4")
        precondition((try? Data(contentsOf: firstName)) == data)
        try fm.removeItem(at: firstName)
        try fm.createSymbolicLink(at: firstName, withDestinationURL: secondResult)
        precondition(first.savedURL == nil)

        let link = try prepare()
        try fm.createSymbolicLink(at: link.writerURL, withDestinationURL: secondResult)
        expect(.save) { _ = try link.finish() }
        let hardLink = try prepare()
        try fm.linkItem(at: secondResult, to: hardLink.writerURL)
        expect(.save) { _ = try hardLink.finish() }
        let stale = try prepare(), stage = stale.writerURL.deletingLastPathComponent()
        try data.write(to: stale.writerURL)
        let moved = base.appendingPathComponent("swapped", isDirectory: true)
        try fm.moveItem(at: stage, to: moved)
        try fm.createSymbolicLink(at: stage, withDestinationURL: moved)
        expect(.location) { _ = try stale.finish() }

        // Keep interrupted media in place. A later recording must not reuse it.
        var interrupted: RecordingDestination? = try prepare()
        let partial = interrupted!.writerURL
        try data.write(to: partial)
        interrupted = nil
        precondition((try? Data(contentsOf: partial)) == data)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: base.path)
        expect(.location) { _ = try prepare() }
    }

    static func lifecycle() {
        var state = MeetingLifecycle()
        precondition(!state.active && !state.requestStop())
        state.start()
        precondition(state.phase == .starting && !state.requestStop())
        precondition(state.phase == .stopping && state.started())
        precondition(!state.requestStop() && !state.finished)
        state.outputFinished(true)
        precondition(!state.finished)
        state.streamFinished()
        precondition(state.finished && state.saved == true)
        state.start()
        precondition(!state.started() && state.phase == .recording)
        precondition(state.requestStop() && !state.requestStop())
        state.streamFinished()
        precondition(!state.finished && !state.started())
        state.outputFinished(false)
        state.outputFinished(true)
        precondition(state.finished && state.saved == false)
    }

    static func mixing() throws {
        var mix = MeetingMix(), output = [Float]()
        func write(_ pcm: UnsafeBufferPointer<Float>) {
            precondition(pcm.count <= 4096)
            output.append(contentsOf: pcm)
        }
        expect(.audio) { try mix.finish(write: write) }
        let samples: [Float] = [0.25, 0.75, -0.75]
        try samples.withUnsafeBufferPointer {
            try mix.add($0, at: 0, write: write)
            try mix.add($0, at: 0, write: write)
            try mix.add($0, at: 1, write: write)
        }
        // The mixer delivers bounded blocks before Stop, retaining only
        // a short window to align late microphone and system samples.
        precondition(output.count == MeetingMix.rate * 3 / 4)
        try mix.finish(write: write)
        precondition(output.count == MeetingMix.rate + 3)
        precondition(Array(output.prefix(3)) == [0.5, 1, -1])
        precondition(Array(output.suffix(3)) == samples)
        precondition(output.dropFirst(3).dropLast(3).allSatisfy { $0 == 0 })
        samples.withUnsafeBufferPointer { pcm in
            for time: Double in [1e99, .nan, .infinity] {
                expect(.audio) { try mix.add(pcm, at: time, write: write) }
            }
        }
    }
}
