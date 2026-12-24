import CryptoKit
import Foundation

// No screen, microphone, windows, application or real user files. Exercise
// the consent, stop ordering, file boundaries and mono mix with fixture data.
@main
private struct MeetingTests {
    static func main() async throws {
        try policy()
        try localSaving()
        lifecycle()
        try mixing()
        try await device()
        try await transfer()
        try await stop()
        try await sources()
        try await today()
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

    static func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    // the device is enrolled once, its file has mode 0600 and is used again after a restart. not_connected enrols once more. A begin with not_found is asked again at Stop
    @MainActor
    static func device() async throws {
        let world = try World(), door = world.door
        defer { world.close() }
        door.notes["note-1"] = false
        let first = world.app()
        guard let one = first.open(world.target("note-1"), media: try world.media(), mime: "video/mp4",
                                   microphone: false, shared: true) else { preconditionFailure("No take") }
        await first.reserve(one).value
        precondition(door.enrolments.count == 1 && door.uploads[one.upload]?.state == "reserved")
        let kept = world.support.appendingPathComponent("note-take.json")
        let mode = try FileManager.default.attributesOfItem(atPath: kept.path)[.posixPermissions] as? Int
        precondition(mode == 0o600)
        let device = door.enrolments[0]
        precondition(device.hasPrefix("app-") && UUID(uuidString: String(device.dropFirst(4))) != nil)

        // After a restart the same device goes on and is not enrolled again.
        let second = world.app()
        guard let two = second.open(world.target("note-1"), media: try world.media(), mime: "video/mp4",
                                    microphone: false, shared: true) else { preconditionFailure("No take") }
        await second.reserve(two).value
        precondition(door.enrolments == [device] && door.uploads[two.upload]?.device == device)

        // The coordinator no longer knows the device: one more enrolment, and the begin goes through.
        door.replicas.removeAll()
        guard let three = second.open(world.target("note-1"), media: try world.media(), mime: "video/mp4",
                                      microphone: false, shared: true) else { preconditionFailure("No take") }
        await second.reserve(three).value
        precondition(door.enrolments == [device, device] && door.uploads[three.upload]?.state == "reserved")

        // The page is still sending the note: not_found at the start, and the begin is asked again at Stop.
        let bytes = world.bytes(1000), late = try world.media()
        guard let four = second.open(world.target("note-late"), media: late, mime: "video/mp4",
                                     microphone: false, shared: true) else { preconditionFailure("No take") }
        await second.reserve(four).value
        precondition(door.uploads[four.upload] == nil && door.begins[four.upload] == 1)
        door.notes["note-late"] = false
        try bytes.write(to: late)
        await second.stopped(four, file: late, duration: 2).value
        precondition(door.begins[four.upload] == 2 && door.media[four.file] == bytes && !exists(late))

        // A note that is still not there at Stop: a failure with its action, and the file stays.
        var last: NoteTake.Take?
        let never = try world.media()
        guard let five = second.open(world.target("note-none"), media: never, mime: "video/mp4",
                                     microphone: false, shared: true, tell: { last = $0 })
        else { preconditionFailure("No take") }
        await second.reserve(five).value
        try bytes.write(to: never)
        await second.stopped(five, file: never, duration: 2).value
        precondition(door.begins[five.upload] == 2 && last?.state == .failed && last?.reason == "not_found")
        precondition(last?.line.contains("Sign in again") == true && exists(never) && door.media[five.file] == nil)
    }

    // over a small local server: reserve, pieces, a lost answer, an ended process, finish and read back. One file, the same IDs, and the file on disk goes last
    // The server is a made-up door in this process, and the ended process a second NoteTake over the same folders:
    // a test here opens no port and starts no process.
    @MainActor
    static func transfer() async throws {
        let world = try World(), door = world.door
        defer { world.close() }
        door.notes["note-1"] = false
        let bytes = world.bytes(NoteTake.pieceBytes * 2 + 1000), media = try world.media()
        let manifest = URL(fileURLWithPath: media.path + ".take.json")
        let first = world.app()
        guard let take = first.open(world.target("note-1", anchor: 7), media: media, mime: "video/mp4",
                                    microphone: true, shared: true) else { preconditionFailure("No take") }
        await first.reserve(take).value
        precondition(door.uploads[take.upload]?.state == "reserved" && door.uploads[take.upload]?.block == "block-1")
        precondition(door.uploads[take.upload]?.anchor == 7 && door.uploads[take.upload]?.file == take.file)
        try bytes.write(to: media)

        // The answer to the first piece is lost, and the process ends while the second piece is on its way.
        door.lose["notes.piece 0"] = 1
        door.before = { [unowned door] name in if name == "notes.piece 1" { door.down = true } }
        await first.stopped(take, file: media, duration: 3).value
        precondition(door.calls.filter { $0 == "notes.piece 0" }.count == 2 && door.media.isEmpty && exists(media))
        let held = try JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as? [String: Any]
        precondition(held?["upload"] as? String == take.upload && held?["file"] as? String == take.file)
        precondition(held?["id"] as? String == take.id && held?["state"] as? String == "here")
        let mode = try FileManager.default.attributesOfItem(atPath: manifest.path)[.posixPermissions] as? Int
        precondition(mode == 0o600)

        // A new process finds the manifest. Status first, only the pieces that are missing, finish and the read
        // back, and the file on disk is still there at both.
        door.down = false
        door.before = { name in
            if name == "notes.finish" || name == "notes.file" { precondition(exists(media)) }
        }
        let from = door.calls.count
        let second = world.app()
        await second.resume().value
        precondition(Array(door.calls[from...]) ==
            ["notes.status", "notes.piece 1", "notes.piece 2", "notes.finish", "notes.file"])
        precondition(door.media == [take.file: bytes] && door.uploads.count == 1 && door.enrolments.count == 1)
        precondition(!exists(media) && !exists(manifest) && !exists(media.deletingLastPathComponent()))

        // Nothing is left to do.
        let done = door.calls.count
        await second.resume().value
        precondition(door.calls.count == done)
    }

    // Stop saves without a second press. A deleted note and a full disk keep the file and name the action
    @MainActor
    static func stop() async throws {
        let world = try World(), door = world.door, app = world.app()
        defer { world.close() }
        let bytes = world.bytes(5000)
        door.notes["note-1"] = false
        var states = [NoteTake.Take.State]()
        let media = try world.media()
        guard let take = app.open(world.target("note-1"), media: media, mime: "audio/mp4", microphone: true,
                                  shared: false, tell: { states.append($0.state) })
        else { preconditionFailure("No take") }
        await app.reserve(take).value
        try bytes.write(to: media)
        await app.stopped(take, file: media, duration: 1.5).value
        precondition(states == [.finalising, .here, .sending, .saved])
        precondition(door.media[take.file] == bytes && door.uploads[take.upload]?.state == "done" && !exists(media))

        // The note was deleted while the take went on: the file stays, and the action is named.
        var last: NoteTake.Take?
        door.notes["note-2"] = false
        let gone = try world.media()
        guard let second = app.open(world.target("note-2"), media: gone, mime: "audio/mp4", microphone: true,
                                    shared: false, tell: { last = $0 }) else { preconditionFailure("No take") }
        await app.reserve(second).value
        door.notes["note-2"] = true
        try bytes.write(to: gone)
        await app.stopped(second, file: gone, duration: 1).value
        precondition(last?.state == .failed && last?.reason == "note_deleted")
        precondition(last?.line.contains("Restore the note") == true && exists(gone) && door.media[second.file] == nil)
        // The person restores the note and tries again, and the same upload goes on.
        door.notes["note-2"] = false
        await app.retry(second).value
        precondition(last?.state == .saved && door.media[second.file] == bytes && !exists(gone))

        // No room at the coordinator.
        door.notes["note-3"] = false
        door.room = false
        let full = try world.media()
        guard let third = app.open(world.target("note-3"), media: full, mime: "audio/mp4", microphone: true,
                                   shared: false, tell: { last = $0 }) else { preconditionFailure("No take") }
        await app.reserve(third).value
        try bytes.write(to: full)
        await app.stopped(third, file: full, duration: 1).value
        precondition(last?.state == .failed && last?.reason == "full" && last?.line.contains("Make room") == true)
        precondition(exists(full) && door.media[third.file] == nil)
        // Keep on This Mac: the file stays as a recording without a note, and nothing of it is sent later.
        await app.leave(third).value
        precondition(exists(full) && !exists(URL(fileURLWithPath: full.path + ".take.json")))
        door.room = true
        let before = door.calls.count
        await app.resume().value
        precondition(door.calls.count == before && door.media[third.file] == nil)

        // A file that is larger than a note takes: it stays, and no byte of it is sent.
        let large = try world.media()
        guard let fourth = app.open(world.target("note-3"), media: large, mime: "video/mp4", microphone: false,
                                    shared: true, tell: { last = $0 }) else { preconditionFailure("No take") }
        await app.reserve(fourth).value
        precondition(FileManager.default.createFile(atPath: large.path, contents: nil))
        let handle = try FileHandle(forWritingTo: large)
        try handle.truncate(atOffset: UInt64(NoteTake.limit + 1))
        try handle.close()
        await app.stopped(fourth, file: large, duration: 1).value
        precondition(last?.state == .failed && last?.reason == "full" && exists(large))
        precondition(door.uploads[fourth.upload]?.state == "reserved")

        // A disk of this Mac that takes no manifest: no take, and the recording goes on as it does without a note.
        let nowhere = world.root.appendingPathComponent("missing", isDirectory: true).appendingPathComponent("Take.mp4")
        precondition(app.open(world.target("note-1"), media: nowhere, mime: "video/mp4", microphone: false,
                              shared: true) == nil)
    }

    // system sound alone, microphone alone and both, with made-up sources: exactly those tracks in the file
    @MainActor
    static func sources() async throws {
        let world = try World(), door = world.door, app = world.app()
        defer { world.close() }
        let bytes = world.bytes(3000)
        let system: [Float] = [0.25, -0.5, 0.125], voice: [Float] = [0.5, 0.25, -0.25]
        for (index, (shared, microphone)) in [(true, false), (false, true), (true, true)].enumerated() {
            // The file of sound holds what the chosen sources gave, and nothing of one that was not chosen.
            var mix = MeetingMix(), written = [Float]()
            func write(_ pcm: UnsafeBufferPointer<Float>) { written.append(contentsOf: pcm) }
            for (chosen, samples) in [(shared, system), (microphone, voice)] where chosen {
                try samples.withUnsafeBufferPointer { try mix.add($0, at: 0, write: write) }
            }
            try mix.finish(write: write)
            precondition(written == (0..<3).map { (shared ? system[$0] : 0) + (microphone ? voice[$0] : 0) })

            // The take names the same sources, and the note gets the file that was written.
            let options = MeetingOptions(video: true, system: shared, microphone: microphone)
            let note = "note-\(index)", media = try world.media()
            door.notes[note] = false
            guard let take = app.open(world.target(note), media: media, mime: "video/mp4",
                                      microphone: options.microphone, shared: options.system)
            else { preconditionFailure("No take") }
            precondition(take.sound == NoteTake.Take.Sound(microphone: microphone, shared: shared))
            await app.reserve(take).value
            precondition(door.uploads[take.upload]?.sound == true)
            try bytes.write(to: media)
            await app.stopped(take, file: media, duration: 1).value
            precondition(door.media[take.file] == bytes && door.media.count == index + 1)
        }
        // No sound was chosen: none is promised.
        door.notes["note-silent"] = false
        guard let silent = app.open(world.target("note-silent"), media: try world.media(), mime: "video/mp4",
                                    microphone: false, shared: false) else { preconditionFailure("No take") }
        await app.reserve(silent).value
        precondition(door.uploads[silent.upload]?.sound == false)
    }

    // with the switch at today the recorder does what it does now
    @MainActor
    static func today() async throws {
        let world = try World(), door = world.door, app = world.app()
        defer { world.close() }
        // The page of today names no take, so no target stands, and nothing is asked of the hub.
        precondition(NoteTake.shared.takeTarget() == nil)
        await app.resume().value
        precondition(door.calls.isEmpty && !exists(world.support.appendingPathComponent("note-take.json")))

        // Without a hub no take is opened, and nothing is written beside the recording.
        let media = try world.media()
        precondition(NoteTake(recordings: world.recordings).open(world.target("note-1"), media: media,
            mime: "video/mp4", microphone: false, shared: true) == nil)
        let beside = try FileManager.default.contentsOfDirectory(atPath: media.deletingLastPathComponent().path)
        precondition(beside.isEmpty)

        // A hub whose door is closed takes nothing: the recording stays on this Mac, whole.
        door.off = true
        door.notes["note-1"] = false
        var last: NoteTake.Take?
        guard let take = app.open(world.target("note-1"), media: media, mime: "video/mp4", microphone: false,
                                  shared: true, tell: { last = $0 }) else { preconditionFailure("No take") }
        await app.reserve(take).value
        try world.bytes(2000).write(to: media)
        await app.stopped(take, file: media, duration: 1).value
        precondition(last?.state == .here && last?.reason == "offline" && door.calls.isEmpty)
        precondition((try? Data(contentsOf: media)) == world.bytes(2000) && door.media.isEmpty)
    }
}

/// The folders of one test, under the folder that the test runs in, and the door of its made-up coordinator.
@MainActor
private final class World {
    let root: URL, support: URL, recordings: URL
    let door = MadeUpDoor()

    init() throws {
        let fm = FileManager.default
        root = URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent(UUID().uuidString, isDirectory: true)
        support = root.appendingPathComponent("support", isDirectory: true)
        recordings = root.appendingPathComponent("Luma Recordings", isDirectory: true)
        try fm.createDirectory(at: support, withIntermediateDirectories: true)
        try fm.createDirectory(at: recordings, withIntermediateDirectories: true)
    }

    func close() { try? FileManager.default.removeItem(at: root) }

    /// The app after a start: it knows the folders and the door, waits no real time and has a fixed time of day.
    func app() -> NoteTake {
        let take = NoteTake(recordings: recordings)
        take.connect(folder: support, post: { [door] body in try await door.post(body) })
        take.sleep = { _ in }
        take.now = { Date(timeIntervalSince1970: 1_800_000_000) }
        return take
    }

    /// Where a new recording is written: a folder of its own, as RecordingDestination makes it.
    func media(_ name: String = "Take.mp4") throws -> URL {
        let stage = recordings.appendingPathComponent("In progress " + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: stage, withIntermediateDirectories: false)
        return stage.appendingPathComponent(name, isDirectory: false)
    }

    func target(_ note: String, anchor: Int? = nil) -> NoteTake.Target {
        NoteTake.Target(note: note, block: "block-1", anchor: anchor)
    }

    func bytes(_ count: Int) -> Data { Data((0..<count).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ 7) }) }
}

/// A made-up coordinator behind the door: the entries of notes that a take uses, as Contract 4G gives them, in
/// memory. No port, no process.
@MainActor
private final class MadeUpDoor {
    struct Upload {
        var file: String, note: String, block: String, device: String
        var anchor: Int?
        var sound: Bool?
        var size: Int?
        var raw: String?
        var got: [String?]
        var state: String
        var reason: String?
    }
    var replicas = Set<String>(), enrolments = [String]()
    /// A note by its ID: false while it is there, true once it is deleted.
    var notes = [String: Bool]()
    var uploads = [String: Upload](), begins = [String: Int]()
    var pieces = [String: [Int: Data]]()
    /// The finished files by their ID.
    var media = [String: Data]()
    /// The entries that were run, in order. A piece is named with its index.
    var calls = [String]()
    /// How many answers of an entry are lost after its work was done.
    var lose = [String: Int]()
    var down = false, off = false, room = true
    var before: ((String) -> Void)?

    func post(_ body: Data) async throws -> (Int, Data) {
        guard !down else { throw URLError(.cannotConnectToHost) }
        if off { return (404, try JSONSerialization.data(withJSONObject: ["error": "Closed.", "code": "engine_off"])) }
        guard let sent = try JSONSerialization.jsonObject(with: body) as? [String: Any], sent.count == 2,
              let entry = sent["entry"] as? String, let input = sent["input"] as? [String: Any]
        else { preconditionFailure("Not the body of the door") }
        let name = entry == "notes.piece" ? entry + " \(input["index"] as? Int ?? -1)" : entry
        before?(name)
        guard !down else { throw URLError(.cannotConnectToHost) }
        calls.append(name)
        let value = run(entry, input)
        if let left = lose[name], left > 0 {
            lose[name] = left - 1
            throw URLError(.networkConnectionLost)
        }
        if let status = value["thrown"] as? Int {
            return (status, try JSONSerialization.data(withJSONObject: ["error": "Refused.", "code": value["code"] ?? ""]))
        }
        return (200, try JSONSerialization.data(withJSONObject: ["value": value]))
    }

    private func refused(_ code: String) -> [String: Any] { ["ok": false, "code": code] }
    private func got(_ row: Upload) -> [Any] { row.got.map { $0.map { $0 as Any } ?? NSNull() } }
    private func hex(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }

    private func run(_ entry: String, _ input: [String: Any]) -> [String: Any] {
        guard let device = input["device"] as? String, device.hasPrefix("app-")
        else { preconditionFailure("No device") }
        if entry == "notes.enrol" {
            // The raw point of a P-256 key has 65 bytes.
            precondition((input["publicKey"] as? String)?.count == 87)
            enrolments.append(device)
            replicas.insert(device)
            return ["ok": true, "cursor": 0, "envelope": [String: Any](), "line": "first",
                    "account": "account-1", "workspace": "workspace-1"]
        }
        guard replicas.contains(device) else { return refused("not_connected") }
        let id = input["upload"] as? String ?? ""
        switch entry {
        case "notes.begin":
            begins[id, default: 0] += 1
            guard let file = input["file"] as? String, let note = input["note"] as? String,
                  let block = input["block"] as? String, input["name"] is String, input["mime"] is String
            else { return refused("invalid_input") }
            let size = input["size"] as? Int, raw = input["raw"] as? String, count = input["pieces"] as? Int
            if var row = uploads[id] {
                guard row.file == file, row.note == note, row.block == block else { return refused("key_reused") }
                if row.state == "reserved", let size, let raw, let count {
                    let deleted = notes[note] != false
                    row.size = size
                    row.raw = raw
                    row.got = Array(repeating: nil, count: count)
                    row.state = deleted ? "paused" : "open"
                    row.reason = deleted ? "note_deleted" : nil
                    uploads[id] = row
                } else if row.size != size || row.raw != raw {
                    return refused("key_reused")
                }
                return ["ok": true, "state": uploads[id]?.state ?? "", "got": got(uploads[id] ?? row)]
            }
            guard let deleted = notes[note] else { return refused("not_found") }
            guard room else { return refused("invalid_input") }
            let row = Upload(file: file, note: note, block: block, device: device, anchor: input["anchor"] as? Int,
                             sound: input["sound"] as? Bool, size: size, raw: raw,
                             got: Array(repeating: nil, count: count ?? 0),
                             state: size == nil ? "reserved" : deleted ? "paused" : "open",
                             reason: deleted ? "note_deleted" : nil)
            uploads[id] = row
            return ["ok": true, "state": row.state, "got": got(row)]
        case "notes.piece":
            guard var row = uploads[id] else { return refused("not_found") }
            guard let index = input["index"] as? Int, row.got.indices.contains(index),
                  let bytes = (input["data"] as? String).flatMap({ Data(base64Encoded: $0) }), !bytes.isEmpty,
                  bytes.count <= NoteTake.pieceBytes else { return refused("invalid_input") }
            let digest = hex(bytes)
            if let had = row.got[index] {
                return had == digest ? ["ok": true, "got": got(row)] : refused("key_reused")
            }
            guard row.state == "open" else { return refused("invalid_input") }
            pieces[id, default: [:]][index] = bytes
            row.got[index] = digest
            uploads[id] = row
            return ["ok": true, "got": got(row)]
        case "notes.status":
            guard let row = uploads[id] else { return refused("not_found") }
            return ["ok": true, "state": row.state, "reason": row.reason.map { $0 as Any } ?? NSNull(), "got": got(row)]
        case "notes.finish":
            guard var row = uploads[id] else { return refused("not_found") }
            if row.state == "done" { return ["ok": true, "revision": 1, "n": 1] }
            if notes[row.note] != false {
                row.state = "paused"
                row.reason = "note_deleted"
                uploads[id] = row
                return refused("invalid_input")
            }
            guard row.state == "open", !row.got.contains(where: { $0 == nil }) else { return refused("invalid_input") }
            var all = Data()
            for index in row.got.indices { all.append(pieces[id]?[index] ?? Data()) }
            guard all.count == row.size, hex(all) == row.raw else { return refused("invalid_input") }
            row.state = "done"
            uploads[id] = row
            media[row.file] = all
            return ["ok": true, "revision": 1, "n": 1]
        case "notes.file":
            guard let all = (input["file"] as? String).flatMap({ media[$0] })
            else { return ["thrown": 404, "code": "not_found"] }
            return ["index": 0, "pieces": (all.count + NoteTake.pieceBytes - 1) / NoteTake.pieceBytes, "raw": hex(all),
                    "data": all.prefix(NoteTake.pieceBytes).base64EncodedString()]
        case "notes.choose":
            guard var row = uploads[id] else { return refused("not_found") }
            guard row.state != "done" else { return refused("invalid_input") }
            switch input["choice"] as? String {
            case "discard":
                row.state = "discarded"
                row.reason = nil
            case "restore":
                guard notes[row.note] == false, row.state != "discarded" else { return refused("invalid_input") }
                row.state = row.size == nil ? "reserved" : "open"
                row.reason = nil
            default:
                return refused("invalid_input")
            }
            uploads[id] = row
            return ["ok": true, "state": row.state]
        default:
            preconditionFailure("An entry that a take does not use")
        }
    }
}
