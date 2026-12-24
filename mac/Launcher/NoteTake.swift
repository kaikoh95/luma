import CryptoKit
import Foundation

/// Contract 5.12, THE MAC'S RECORDER. A take of the Mac app goes into its note by itself: the block is reserved when
/// the capture starts, and Stop sends the file. The IDs lie in a manifest beside the file that is being written, so
/// the same take goes on after the app or the coordinator ended. The file on disk stays until the coordinator has
/// finished it and it was read back.
@MainActor
final class NoteTake {
    static let shared = NoteTake()
    /// Contract 4G: a piece has 384 KiB, and a file at most 32 MiB.
    nonisolated static let pieceBytes = 384 * 1024, limit = 32 * 1024 * 1024
    private static let suffix = ".take.json", stage = "In progress "

    /// The note and the block that the next take from the screen goes to.
    struct Target: Equatable {
        let note: String, block: String
        let anchor: Int?

        init(note: String, block: String, anchor: Int?) {
            self.note = note
            self.block = block
            self.anchor = anchor
        }

        /// The message of the page: two IDs and a whole number or null, and nothing else.
        init?(message: Any) {
            guard let fields = message as? [String: Any], fields.count == 3,
                  let note = fields["note"] as? String, (1...128).contains(note.utf16.count),
                  let block = fields["block"] as? String,
                  block.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil,
                  let place = fields["anchor"] else { return nil }
            if place is NSNull {
                anchor = nil
            } else {
                guard let number = place as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                      let whole = Int(exactly: number.doubleValue), (0...9_007_199_254_740_991).contains(whole)
                else { return nil }
                anchor = whole
            }
            self.note = note
            self.block = block
        }
    }

    struct Take: Codable, Equatable {
        enum State: String, Codable { case recording, finalising, here, sending, saved, recoverable, failed }
        struct Sound: Codable, Equatable { var microphone: Bool, shared: Bool }
        struct Scope: Codable, Equatable { var account: String, workspace: String }

        var id: String, note: String, block: String, upload: String, file: String, name: String, mime: String
        var anchor: Int?
        var sound: Sound
        var startedAt: Double
        var stoppedAt: Double?
        var duration: Double?
        var state = State.recording
        var reason: String?
        /// The finished file. While the take records, the file stands beside the manifest under its name.
        var path: String?
        var scope: Scope?
        /// Where the manifest lies. It is no part of it.
        var place = URL(fileURLWithPath: "/")

        private enum CodingKeys: String, CodingKey {
            case id, note, block, upload, file, name, mime, anchor, sound, startedAt, stoppedAt, duration, state,
                 reason, path, scope
        }

        var media: URL {
            path.map { URL(fileURLWithPath: $0) } ?? place.deletingLastPathComponent().appendingPathComponent(name)
        }

        /// The state in words, and for a take that did not get into its note what the person can do.
        var line: String {
            switch state {
            case .recording: return "Recording locally"
            case .finalising: return "Finalising"
            case .here:
                return reason == "offline"
                    ? "Saved here. Luma saves it to the note when its coordinator answers." : "Saved here"
            case .sending: return "Saving to note"
            case .saved: return "Saved to note"
            case .recoverable: return "Recoverable"
            case .failed: return "Failed. " + action
            }
        }

        var action: String {
            switch reason {
            case "note_deleted":
                return "The note was deleted. Restore the note in Luma, then choose Try Again. The recording stays on this Mac."
            case "full":
                return "The recording is larger than 32 MB, or the note or its workspace has no room. Make room, then choose Try Again. The recording stays on this Mac."
            case "unreadable_media":
                return "Luma could not read the recording as sound or video. Choose Try Again to attach it as a file. The recording stays on this Mac."
            case "gone":
                return "The recording is no longer on this Mac."
            default:
                return "Luma could not find the note. Sign in again in Luma, then choose Try Again. The recording stays on this Mac."
            }
        }
    }

    private struct Device: Codable {
        var device: String, privateKey: String, publicKey: String
        var enrolled = false
        var account: String?, workspace: String?
        var scope: Take.Scope? {
            guard let account, let workspace else { return nil }
            return Take.Scope(account: account, workspace: workspace)
        }
    }

    /// The door did not answer.
    struct Lost: Error {}
    /// One piece of work at the door. After not_connected the device is enrolled once more, and only once.
    private final class Session { var enrolledAgain = false }
    private struct Sums: Sendable { let size: Int, whole: String, pieces: [String] }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
    private static let client: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.urlCache = nil
        config.httpCookieStorage = nil
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()

    /// Set by the press in the editor, and taken once by the setup that this press opens.
    var target: Target?
    func takeTarget() -> Target? {
        defer { target = nil }
        return target
    }

    /// The wait between two tries, in milliseconds, and the time of day. A test gives its own.
    var sleep: (UInt64) async -> Void = { try? await Task.sleep(nanoseconds: $0 * 1_000_000) }
    var now: () -> Date = { Date() }

    private let recordings: URL
    private var folder: URL?
    private var post: ((Data) async throws -> (Int, Data))?
    private var listeners = [String: (Take) -> Void]()
    private var live = Set<String>(), running = Set<String>()
    private var reserving = [String: Task<Void, Never>]()
    private var enrolling: Task<Void, Error>?
    private var resuming: Task<Void, Never>?

    init(recordings: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Movies", isDirectory: true)
        .appendingPathComponent(RecordingDestination.folder, isDirectory: true)) {
        self.recordings = recordings
    }

    /// The address and the bearer of the hub, as the page has them, and the folder that keeps the device.
    func connect(folder: URL, request: @escaping () -> URLRequest) {
        connect(folder: folder, post: { body in
            var asked = request()
            asked.httpMethod = "POST"
            asked.httpBody = body
            asked.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let (data, response) = try await Self.client.data(for: asked)
            return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
        })
    }

    func connect(folder: URL, post: @escaping (Data) async throws -> (Int, Data)) {
        self.folder = folder
        self.post = post
    }

    // MARK: - The take

    /// Before the first byte: the IDs are made once and written beside the file. nil where there is no hub or the
    /// manifest cannot be written, and the recording then goes on as it does without a note.
    func open(_ target: Target, media: URL, mime: String, microphone: Bool, shared: Bool,
              tell: ((Take) -> Void)? = nil) -> Take? {
        guard post != nil else { return nil }
        let id = { UUID().uuidString.lowercased() }
        let take = Take(id: id(), note: target.note, block: target.block, upload: id(), file: id(),
                        name: media.lastPathComponent, mime: mime, anchor: target.anchor,
                        sound: Take.Sound(microphone: microphone, shared: shared),
                        startedAt: now().timeIntervalSince1970 * 1000,
                        place: URL(fileURLWithPath: media.path + Self.suffix))
        guard store(take) else { return nil }
        live.insert(take.id)
        listeners[take.id] = tell
        return take
    }

    /// The capture has started: the block is reserved. What fails here is met again at Stop.
    @discardableResult
    func reserve(_ take: Take) -> Task<Void, Never> {
        let task = Task {
            let answer = try? await self.enrolled("notes.begin", self.request(take, [:]), Session())
            if answer != nil, var held = self.load(take.place), held.scope == nil,
               let scope = (try? self.device())?.scope {
                held.scope = scope
                self.store(held)
            }
        }
        reserving[take.id] = task
        return task
    }

    /// Stop. The file is whole, and it goes to its note without another press.
    @discardableResult
    func stopped(_ take: Take, file: URL, duration: Double) -> Task<Void, Never> {
        live.remove(take.id)
        let waited = reserving.removeValue(forKey: take.id)
        // The manifest names the finished file before this returns: the app may end right after Stop.
        guard var held = load(take.place) else { return Task {} }
        held.path = file.path
        held.stoppedAt = now().timeIntervalSince1970 * 1000
        held.duration = duration.isFinite ? max(0, duration) : nil
        held = set(held, .finalising, nil)
        _ = set(held, .here, nil)
        return Task {
            await waited?.value
            if let found = self.load(take.place) { await self.send(found) }
        }
    }

    /// A take that is left: its place in the note is given back, and the manifest goes. Whatever was recorded stays
    /// on this Mac as a recording without a note. It is what Keep on This Mac does, and a capture that failed.
    @discardableResult
    func leave(_ take: Take) -> Task<Void, Never> {
        live.remove(take.id)
        listeners[take.id] = nil
        let waited = reserving.removeValue(forKey: take.id)
        return Task {
            await waited?.value
            guard !self.running.contains(take.id) else { return }
            self.forget(take)
            _ = try? await self.enrolled("notes.choose", ["upload": take.upload, "choice": "discard"], Session())
        }
    }

    /// The person's action on a failed take.
    @discardableResult
    func retry(_ take: Take) -> Task<Void, Never> {
        Task {
            guard let held = self.load(take.place), held.state == .failed, !self.running.contains(held.id)
            else { return }
            var choice: [String: Any]?
            if held.reason == "note_deleted" { choice = ["upload": held.upload, "choice": "restore"] }
            if held.reason == "unreadable_media" {
                choice = ["upload": held.upload, "choice": "attach", "note": held.note]
            }
            if let choice {
                guard let answer = try? await self.ask("notes.choose", choice, Session()),
                      answer["ok"] as? Bool == true else { return }
            }
            await self.send(held)
        }
    }

    /// After a start, and whenever the hub is there again: every take that did not reach its note goes on. A failed
    /// one waits for the person.
    @discardableResult
    func resume() -> Task<Void, Never> {
        if let resuming { return resuming }
        let task = Task {
            await self.resumeAll()
            self.resuming = nil
        }
        resuming = task
        return task
    }

    private func resumeAll() async {
        guard post != nil else { return }
        for place in manifests() {
            guard var take = load(place), !live.contains(take.id), !running.contains(take.id) else { continue }
            switch take.state {
            case .recording, .recoverable, .finalising:
                // Found again: the app ended before Stop. What was written is the take.
                take.stoppedAt = take.stoppedAt ?? now().timeIntervalSince1970 * 1000
                take = set(take, .recoverable, nil)
                take = set(take, .finalising, nil)
                await send(set(take, .here, nil))
            case .here, .sending, .saved:
                await send(take)
            case .failed:
                break
            }
        }
    }

    // MARK: - Sending

    private func send(_ given: Take) async {
        guard !running.contains(given.id) else { return }
        running.insert(given.id)
        defer { running.remove(given.id) }
        var take = set(given, .sending, nil)
        let session = Session(), media = take.media
        let upload: [String: Any] = ["upload": take.upload]
        do {
            let found = (try? FileManager.default.attributesOfItem(atPath: media.path))?[.size] as? NSNumber
            guard let size = found?.intValue, size > 0 else {
                // No file: it went after the read back and the manifest stayed, or the person took it away.
                let status = try await ask("notes.status", upload, session)
                let done = status["state"] as? String == "done"
                if !done { _ = try? await enrolled("notes.choose", upload.merging(["choice": "discard"]) { $1 }, session) }
                forget(take)
                take.state = done ? .saved : .failed
                take.reason = done ? nil : "gone"
                listeners[take.id]?(take)
                return
            }
            guard size <= Self.limit else { _ = set(take, .failed, "full"); return }

            // Never one account's take under another.
            if try !device().enrolled { try await enrol() }
            if let scope = try device().scope {
                if take.scope == nil {
                    take.scope = scope
                    store(take)
                } else if take.scope != scope {
                    _ = set(take, .failed, "not_found")
                    return
                }
            }

            guard let sums = await Self.sums(media), sums.size == size else { throw Lost() }
            let file: [String: Any] = ["size": sums.size, "raw": sums.whole, "pieces": sums.pieces.count,
                                       "duration": take.duration.map { $0 as Any } ?? NSNull()]
            var row = try await self.row(take, file, session)
            if let reason = Self.stopped(row) { _ = set(take, .failed, reason); return }
            if row["state"] as? String != "done" {
                // What the coordinator has is not sent again.
                let got = row["got"] as? [Any] ?? []
                for (index, digest) in sums.pieces.enumerated()
                where !(index < got.count && got[index] as? String == digest) {
                    guard let bytes = await Self.piece(media, index) else { throw Lost() }
                    let answer = try await ask("notes.piece", ["upload": take.upload, "index": index,
                                                               "data": bytes.base64EncodedString()], session)
                    if answer["ok"] as? Bool != true {
                        let status = try await ask("notes.status", upload, session)
                        _ = set(take, .failed, Self.stopped(status) ?? Self.reason(answer))
                        return
                    }
                }
                let finished = try await ask("notes.finish", upload, session)
                if finished["ok"] as? Bool != true {
                    row = try await ask("notes.status", upload, session)
                    if row["state"] as? String != "done" {
                        _ = set(take, .failed, Self.stopped(row) ?? Self.reason(finished))
                        return
                    }
                }
            }
            // Read back before anything of this Mac goes.
            let kept = try await ask("notes.file", ["file": take.file, "index": 0], session)
            guard kept["ok"] as? Bool != false, kept["pieces"] as? Int == sums.pieces.count,
                  kept["raw"] as? String == sums.whole else { _ = set(take, .here, "offline"); return }
            take = set(take, .saved, nil)
            unlink(media.path)
            forget(take)
        } catch {
            _ = set(take, .here, "offline")
        }
    }

    /// The row of the upload, brought to where its pieces can go. Status is asked before every begin: a begin with
    /// nulls that is sent again once the row has its file is key_reused, and that is no lost take.
    private func row(_ take: Take, _ file: [String: Any], _ session: Session) async throws -> [String: Any] {
        let upload: [String: Any] = ["upload": take.upload]
        for attempt in 0..<3 {
            let status = try await ask("notes.status", upload, session)
            let ok = status["ok"] as? Bool == true
            if ok, status["state"] as? String != "reserved" { return status }
            if !ok, status["code"] as? String != "not_found" { return status }
            if let begun = try? await enrolled("notes.begin", request(take, file), session) {
                if begun["ok"] as? Bool == true {
                    return begun["state"] as? String == "paused" ? try await ask("notes.status", upload, session) : begun
                }
                let code = begun["code"] as? String ?? ""
                if !Self.away.contains(code), code != "key_reused" { return begun }
            }
            if attempt < 2 { await sleep(UInt64(500 << attempt)) }
        }
        throw Lost()
    }

    private func request(_ take: Take, _ file: [String: Any]) -> [String: Any] {
        let fields: [String: Any] = [
            "upload": take.upload, "file": take.file, "note": take.note, "name": take.name, "mime": take.mime,
            "size": NSNull(), "raw": NSNull(), "pieces": NSNull(),
            "anchor": take.anchor.map { $0 as Any } ?? NSNull(),
            "sound": take.sound.microphone || take.sound.shared, "duration": NSNull(), "block": take.block
        ]
        return fields.merging(file) { $1 }
    }

    /// Why an upload does not go on, or nil.
    private static func stopped(_ answer: [String: Any]) -> String? {
        guard answer["ok"] as? Bool == true else { return reason(answer) }
        switch answer["state"] as? String {
        case "paused": return answer["reason"] as? String ?? "not_found"
        case "discarded": return "not_found"
        default: return nil
        }
    }
    private static func reason(_ answer: [String: Any]) -> String {
        answer["code"] as? String == "invalid_input" ? "full" : "not_found"
    }

    // MARK: - The door

    private static let away = ["coordinator_offline", "engine_off"]

    /// Three tries, 500 ms doubled. An answer of the door is handed on, a refusal too.
    private func ask(_ entry: String, _ input: [String: Any], _ session: Session) async throws -> [String: Any] {
        for attempt in 0..<3 {
            if let answer = try? await enrolled(entry, input, session),
               !Self.away.contains(answer["code"] as? String ?? "") { return answer }
            if attempt < 2 { await sleep(UInt64(500 << attempt)) }
        }
        throw Lost()
    }

    private func enrolled(_ entry: String, _ input: [String: Any], _ session: Session) async throws -> [String: Any] {
        if try !device().enrolled { try await enrol() }
        let answer = try await call(entry, input)
        guard answer["code"] as? String == "not_connected", !session.enrolledAgain else { return answer }
        session.enrolledAgain = true
        try await enrol()
        return try await call(entry, input)
    }

    /// POST /v1/engine with {entry, input}. The answer of an entry is value. A refusal that the door throws comes as
    /// {error, code} and is told in the form of the others.
    private func call(_ entry: String, _ input: [String: Any]) async throws -> [String: Any] {
        guard let post else { throw Lost() }
        var fields = input
        fields["device"] = try device().device
        let body = try JSONSerialization.data(withJSONObject: ["entry": entry, "input": fields])
        let (status, data) = try await post(body)
        let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        if status == 200, let value = answer?["value"] as? [String: Any] { return value }
        if let code = answer?["code"] as? String { return ["ok": false, "code": code] }
        throw Lost()
    }

    // MARK: - The device

    private var deviceFile: URL? { folder?.appendingPathComponent("note-take.json", isDirectory: false) }

    /// One P-256 pair and one device ID, made once and kept with mode 0600.
    private func device() throws -> Device {
        guard let deviceFile else { throw Lost() }
        if let data = try? Data(contentsOf: deviceFile),
           let found = try? JSONDecoder().decode(Device.self, from: data) { return found }
        let key = P256.KeyAgreement.PrivateKey()
        let made = Device(device: "app-" + UUID().uuidString.lowercased(),
                          privateKey: key.rawRepresentation.base64EncodedString(),
                          publicKey: Self.text(key.publicKey.x963Representation))
        try Self.write(JSONEncoder().encode(made), to: deviceFile)
        return made
    }

    private func enrol() async throws {
        if let enrolling { return try await enrolling.value }
        let task = Task {
            var record = try self.device()
            let answer = try await self.call("notes.enrol", ["publicKey": record.publicKey])
            guard answer["ok"] as? Bool == true else { throw Lost() }
            record.enrolled = true
            record.account = answer["account"] as? String
            record.workspace = answer["workspace"] as? String
            guard let deviceFile = self.deviceFile else { throw Lost() }
            try Self.write(JSONEncoder().encode(record), to: deviceFile)
        }
        enrolling = task
        defer { enrolling = nil }
        try await task.value
    }

    /// The text form of a public key: the raw point, base64 for an address, without padding.
    private static func text(_ bytes: Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    // MARK: - Files

    private func manifests() -> [URL] {
        let fm = FileManager.default
        var found = [URL]()
        for stage in (try? fm.contentsOfDirectory(at: recordings, includingPropertiesForKeys: nil)) ?? []
        where stage.lastPathComponent.hasPrefix(Self.stage) {
            for file in (try? fm.contentsOfDirectory(at: stage, includingPropertiesForKeys: nil)) ?? []
            where file.lastPathComponent.hasSuffix(Self.suffix) { found.append(file) }
        }
        return found.sorted { $0.path < $1.path }
    }

    private func load(_ place: URL) -> Take? {
        guard let data = try? Data(contentsOf: place),
              var take = try? JSONDecoder().decode(Take.self, from: data) else { return nil }
        take.place = place
        return take
    }

    @discardableResult
    private func store(_ take: Take) -> Bool {
        guard let data = try? JSONEncoder().encode(take) else { return false }
        return (try? Self.write(data, to: take.place)) != nil
    }

    private func set(_ take: Take, _ state: Take.State, _ reason: String?) -> Take {
        var next = take
        next.state = state
        next.reason = reason
        store(next)
        listeners[next.id]?(next)
        return next
    }

    /// The manifest goes, and the folder that the file was written in where nothing else is left in it.
    private func forget(_ take: Take) {
        unlink(take.place.path)
        let stage = take.place.deletingLastPathComponent()
        if stage.lastPathComponent.hasPrefix(Self.stage) { rmdir(stage.path) }
    }

    /// A new file with mode 0600 that takes the place of the old one whole.
    nonisolated static func write(_ data: Data, to url: URL) throws {
        let temporary = url.path + "." + UUID().uuidString + ".tmp"
        let fd = Darwin.open(temporary, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw Lost() }
        let written = data.withUnsafeBytes { bytes -> Bool in
            var at = 0
            while at < bytes.count {
                let count = Darwin.write(fd, bytes.baseAddress.map { $0 + at }, bytes.count - at)
                if count <= 0 { return false }
                at += count
            }
            return true
        }
        let done = written && fsync(fd) == 0
        close(fd)
        guard done, rename(temporary, url.path) == 0 else {
            unlink(temporary)
            throw Lost()
        }
    }

    private nonisolated static func hex<D: Sequence>(_ digest: D) -> String where D.Element == UInt8 {
        digest.map { String(format: "%02x", $0) }.joined()
    }

    /// One piece, whole unless the file ends in it.
    private nonisolated static func part(_ handle: FileHandle) -> Data {
        var bytes = Data()
        while bytes.count < pieceBytes, let more = try? handle.read(upToCount: pieceBytes - bytes.count),
              !more.isEmpty { bytes.append(more) }
        return bytes
    }

    /// The size of the file, its SHA-256 and that of each piece.
    private nonisolated static func sums(_ url: URL) async -> Sums? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        var whole = SHA256(), pieces = [String](), size = 0
        while size <= limit {
            let bytes = part(handle)
            if bytes.isEmpty { break }
            whole.update(data: bytes)
            pieces.append(hex(SHA256.hash(data: bytes)))
            size += bytes.count
        }
        return Sums(size: size, whole: hex(whole.finalize()), pieces: pieces)
    }

    private nonisolated static func piece(_ url: URL, _ index: Int) async -> Data? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        guard (try? handle.seek(toOffset: UInt64(index * pieceBytes))) != nil else { return nil }
        let bytes = part(handle)
        return bytes.isEmpty ? nil : bytes
    }
}
