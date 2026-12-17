import CryptoKit
import Foundation
import Security

private final class ServerTrust: NSObject, URLSessionTaskDelegate {
    let host: String
    let fingerprint: String?

    init(base: URL, pin: String) {
        host = base.host ?? ""
        fingerprint = base.absoluteString == Invitation.cloudOrigin ? nil : pin
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard let fingerprint else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host == host, let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
        guard digest.map({ String(format: "%02x", $0) }).joined() == fingerprint else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        urlSession(session, didReceive: challenge, completionHandler: completionHandler)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class Hub: Sendable {
    private let base: URL
    private let token: String?
    private let cloudPin: String?
    private let session: URLSession
    private let trust: ServerTrust

    private init(base: URL, pin: String, token: String?, progress: Bool = false) {
        self.base = base
        self.token = token
        cloudPin = base.absoluteString == Invitation.cloudOrigin ? pin : nil
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = progress ? 16 : 10
        config.timeoutIntervalForResource = progress ? 18 : 50
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.urlCache = nil
        trust = ServerTrust(base: base, pin: pin)
        session = URLSession(configuration: config, delegate: trust, delegateQueue: nil)
    }

    convenience init(_ connection: Connection) {
        self.init(base: connection.base, pin: connection.pin, token: connection.token)
    }

    // A held watch never shares its connection queue with Stop or Steer.
    convenience init(progressFor connection: Connection) {
        self.init(base: connection.base, pin: connection.pin, token: connection.token, progress: true)
    }

    deinit { session.invalidateAndCancel() }

    private struct Uploaded: Decodable { let ok: Bool; let clip: Clip }
    private struct Problem: Decodable { let error: String }
    private struct Paired: Decodable { let deviceId: String; let token: String }
    private struct GoalResponse: Decodable { let goal: Goal }
    private struct Resolved: Decodable { let job: Job }
    private struct Acknowledgement: Decodable { let ok: Bool }
    struct Unauthorized: Error {}

    private func request<T: Decodable>(_ path: String, _ json: [String: Any]? = nil) async throws -> T {
        if let cloudPin {
            let task = try CloudTask(path: path, json: json, token: token, pin: cloudPin)
            let (status, data) = try await task.send(using: session, delegate: trust)
            return try decode(data, status: status)
        }
        var request = URLRequest(url: base.appendingPathComponent("v1/" + path))
        if path == "resources" { request.timeoutInterval = 4 }
        if path == "ask" { request.timeoutInterval = 45 }
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let json {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: json, options: .withoutEscapingSlashes)
        }
        if path == "sessions", json?["op"] as? String == "watch" {
            request.timeoutInterval = 16
            let (bytes, raw) = try await session.bytes(for: request, delegate: trust)
            defer { bytes.task.cancel() }
            let limit = 256 * 1024
            guard let http = raw as? HTTPURLResponse, http.url == request.url,
                  http.expectedContentLength <= limit else { throw LumaError("Progress unavailable.") }
            var data = Data()
            for try await byte in bytes {
                guard data.count < limit else { throw LumaError("Progress unavailable.") }
                data.append(byte)
            }
            return try decode(data, status: http.statusCode)
        }
        let (data, raw) = try await session.data(for: request)
        guard let response = raw as? HTTPURLResponse else { throw LumaError("The coordinator returned an unexpected response.") }
        return try decode(data, status: response.statusCode)
    }

    private func decode<T: Decodable>(_ data: Data, status: Int) throws -> T {
        if status == 401 && token != nil { throw Unauthorized() }
        guard (200...299).contains(status) else {
            let problem = try? JSONDecoder().decode(Problem.self, from: data)
            throw LumaError(problem?.error ?? "The coordinator returned an error (\(status)).")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    static func pair(_ invite: Invitation, name: String) async throws -> Connection {
        let hub = Hub(base: invite.base, pin: invite.pin, token: nil)
        let phone = await PhoneInventory.discover()
        let pair: Paired = try await hub.request("pair", [
            "name": name, "platform": "ios", "code": invite.code, "capabilities": phone.capabilities,
            "mobileAI": phone.model.report, "phoneScreen": true
        ])
        guard !pair.token.isEmpty, !pair.deviceId.isEmpty else { throw LumaError("Incomplete pairing response.") }
        return Connection(base: invite.base, pin: invite.pin, token: pair.token, id: pair.deviceId)
    }

    func state(report: [String: Double]? = nil, autoRun: Bool = false) async throws -> Snapshot {
        var body: [String: Any]?
        if cloudPin != nil, let report, !report.isEmpty {
            let phone = await PhoneInventory.discover()
            var reading: [String: Any] = report
            reading["phoneScreen"] = true
            reading["mobileAI"] = phone.model.report
            reading["capabilities"] = phone.capabilities
            if autoRun { reading["autoRun"] = true }
            body = ["report": reading]
        }
        var state: Snapshot = try await request("state", body)
        if cloudPin != nil {
            state.clipSync = state.clipSyncV1 == true && state.clipSync == true
            let files = state.clipFilesV1 == true
            state.clips = state.clipSync == true
                ? Array((state.clips ?? []).filter { files || $0.isText }.prefix(50)) : []
        }
        return state
    }

    func reportResources(_ sample: [String: Double], autoRun: Bool = false) async throws {
        guard token != nil, !sample.isEmpty else { return }
        let phone = await PhoneInventory.discover()
        var body: [String: Any] = sample
        body["phoneScreen"] = true
        body["mobileAI"] = phone.model.report
        body["capabilities"] = phone.capabilities
        if autoRun { body["autoRun"] = true }
        let _: Acknowledgement = try await request("resources", body)
    }

    static func askData(_ text: String, target: String, chatID: UUID, turnID: UUID?,
                        previousTurnID: UUID? = nil, agent: Bool, continuing checkpoint: AgentCheckpoint? = nil) throws -> [String: Any] {
        var body: [String: Any] = ["text": text, "target": target, "chatId": chatID.uuidString.lowercased(), "advise": true]
        if agent { body["agent"] = true }
        if let turnID {
            body["background"] = true
            body["turnId"] = turnID.uuidString.lowercased()
        }
        if let previousTurnID {
            guard let turnID, turnID != previousTurnID else { throw LumaError("Choose the current turn to steer.") }
            body["steer"] = true
            body["previousTurnId"] = previousTurnID.uuidString.lowercased()
        }
        if let checkpoint {
            guard agent, previousTurnID == nil, let turnID, turnID != checkpoint.id,
                  chatID == checkpoint.turn.chatId, target == checkpoint.machine.id else { throw AgentCheckpoint.stale }
            body["resumeTurnId"] = checkpoint.id.uuidString.lowercased()
            if let revision = checkpoint.provider.runRevision { body["agentRevision"] = revision }
        }
        return body
    }

    func ask(_ text: String, target: String, chatID: UUID, turnID: UUID? = nil,
             previousTurnID: UUID? = nil, agent: Bool = false, continuing checkpoint: AgentCheckpoint? = nil) async throws -> Reply {
        let body = try Self.askData(text, target: target, chatID: chatID, turnID: turnID,
                                    previousTurnID: previousTurnID, agent: agent, continuing: checkpoint)
        let response: Reply = try await request("ask", body)
        if let turnID {
            guard response.session?.chatId == chatID, response.session?.turnId == turnID else {
                throw LumaError("Couldn’t verify this turn. Check Activity before sending again.")
            }
        } else if response.reply == nil {
            throw LumaError("The coordinator returned an incomplete reply.")
        }
        return response
    }

    enum Operation: String { case status, stop, pause }

    func session(_ turn: ChatSession, operation: Operation = .status) async throws -> ChatStatus {
        let response: ChatStatus = try await request("sessions", [
            "op": operation.rawValue, "chatId": turn.chatId.uuidString.lowercased(),
            "turnId": turn.turnId.uuidString.lowercased()
        ])
        guard response.session.chatId == turn.chatId, response.session.turnId == turn.turnId else {
            throw LumaError("This chat has changed. Refresh and check its latest status.")
        }
        if operation == .pause && !response.session.paused { throw AgentCheckpoint.stale }
        return response
    }

    func watch(_ turn: ChatSession, after: Int) async throws -> RunPacket {
        try Task.checkCancellation()
        guard token != nil, turn.planning, let serial = turn.agent?.liveCursor,
              (0...serial).contains(after) else { throw LumaError("Progress unavailable.") }
        let update: RunPacket = try await request("sessions", [
            "op": "watch", "chatId": turn.chatId.uuidString.lowercased(),
            "turnId": turn.turnId.uuidString.lowercased(), "after": after
        ])
        try Task.checkCancellation()
        guard update.valid(for: turn, after: after) else { throw LumaError("Progress changed.") }
        return update
    }

    func choose(_ id: String, target: String?, approve: Bool = false) async throws -> Reply? {
        if let target {
            var body: [String: Any] = ["id": id, "target": target]
            if approve { body["approve"] = true }
            return try await request("placement", body)
        }
        let result: Acknowledgement = try await request("placement", ["id": id, "target": NSNull()])
        guard result.ok else { throw LumaError("Couldn’t discard this request.") }
        return nil
    }

    func phoneScreen(id: String, frame: Data? = nil, fullDisplay: Bool = false) async throws -> Bool {
        var data: [String: Any] = ["op": "phoneScreen", "id": id, "action": "stop"]
        if let frame {
            guard (1...15_000).contains(frame.count) else { return false }
            data["action"] = "frame"
            data["image"] = frame.base64EncodedString()
            data["scope"] = fullDisplay ? "screen" : "app"
        }
        let response: Acknowledgement = try await request("sessions", data)
        return response.ok
    }

    func phoneFrame(jobID: String, jpeg: Data?) async throws {
        var data: [String: Any] = ["op": "phoneFrame", "jobId": jobID]
        if let jpeg {
            guard (1...15_000).contains(jpeg.count) else { throw LumaError("Preview unavailable.") }
            data["image"] = jpeg.base64EncodedString()
        } else {
            data["stop"] = true
        }
        let response: Acknowledgement = try await request("sessions", data)
        guard response.ok else { throw LumaError("Preview unavailable.") }
    }

    func resolve(_ id: String, status: String, result: String? = nil, approval: Int64? = nil) async throws -> Job {
        guard id.wholeMatch(of: /[A-Za-z0-9_-]+/) != nil else { throw LumaError("Invalid request ID.") }
        var json: [String:Any] = ["status": status]
        if let result { json["result"] = result }
        if let approval { json["approval"] = approval }
        let response: Resolved = try await request("jobs/\(id)/resolve", json)
        return response.job
    }

    func apply(_ change: GoalChange) async throws -> Goal {
        let json: [String: String]
        switch change {
        case let .create(mode, brief, target):
            json = ["op": "create", "mode": mode, "brief": brief, "target": target]
        case let .update(operation, id):
            json = ["op": operation.rawValue, "id": id]
        }
        let response: GoalResponse = try await request("goals", json)
        return response.goal
    }

    func clipboard(_ change: ClipboardChange) async throws {
        let json: [String: Any]
        switch change {
        case .enabled(let active): json = ["enabled": active]
        case .share(let text): json = ["text": text]
        case .delete(let id): json = ["delete": id]
        }
        let response: Acknowledgement = try await request("clipboard", json)
        guard response.ok else { throw LumaError("The coordinator couldn’t update clipboard history.") }
    }

    private func fileRequest(_ path: String) throws -> URLRequest {
        guard cloudPin == nil else { throw LumaError("File sharing requires a direct pairing.") }
        guard let token else { throw Unauthorized() }
        var request = URLRequest(url: base.appendingPathComponent("v1/clips" + path))
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 45
        return request
    }

    private struct Transfer: Decodable { let id: String }
    private struct Written: Decodable { let ok: Bool; let offset: Int; let clip: Clip? }

    private func cloudUpload(_ item: Attachment) async throws -> Clip {
        let transfer: Transfer = try await request("clipboard", [
            "op": "begin", "name": item.name, "size": item.data.count, "mime": item.mime
        ])
        let id = transfer.id
        guard UUID(uuidString: id)?.uuidString.lowercased() == id else { throw LumaError("Invalid transfer ID.") }
        do {
            var offset = 0
            while offset < item.data.count {
                try Task.checkCancellation()
                let end = min(offset + ClipChunk.limit, item.data.count)
                let saved: Written = try await request("clipboard", [
                    "op": "write", "id": id, "offset": offset, "bytes": CloudTask.encode(item.data.subdata(in: offset..<end))
                ])
                guard saved.ok, saved.offset == end else { throw LumaError("The upload was interrupted.") }
                if end == item.data.count, let clip = saved.clip, !clip.isText,
                   clip.size == end, clip.fingerprint == item.fingerprint { return clip }
                guard saved.clip == nil else { throw LumaError("The file changed during upload.") }
                offset = end
            }
            throw LumaError("Incomplete upload.")
        } catch {
            // A cancelled caller cannot make a final request on its own task.
            Task { let _: Acknowledgement? = try? await self.request("clipboard", ["op":"cancel", "id":id]) }
            throw error
        }
    }

    func upload(_ item: Attachment) async throws -> Clip {
        if cloudPin != nil { return try await cloudUpload(item) }
        var request = try fileRequest("")
        request.httpMethod = "POST"
        request.setValue(item.mime, forHTTPHeaderField: "Content-Type")
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        request.setValue(item.name.addingPercentEncoding(withAllowedCharacters: allowed), forHTTPHeaderField: "X-Luma-Filename")
        let (data, response) = try await session.upload(for: request, from: item.data)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw Unauthorized() }
        guard (200...299).contains(status) else {
            let issue = try? JSONDecoder().decode(Problem.self, from: data)
            throw LumaError(issue?.error ?? "The coordinator couldn’t save the attachment.")
        }
        let saved = try JSONDecoder().decode(Uploaded.self, from: data)
        guard saved.ok, saved.clip.size == item.data.count else { throw LumaError("Incomplete upload.") }
        return saved.clip
    }

    func download(_ clip: Clip) async throws -> Attachment {
        guard !clip.isText, UUID(uuidString: clip.id) != nil, let name = clip.name,
              let size = clip.size, (1...Attachment.limit).contains(size) else {
            throw LumaError("This attachment is unavailable.")
        }
        if cloudPin != nil {
            var data = Data()
            data.reserveCapacity(size)
            while data.count < size {
                try Task.checkCancellation()
                let packet: ClipChunk = try await request("clipboard", ["op":"read", "id":clip.id, "offset":data.count])
                try packet.append(to: &data, for: clip)
            }
            let item = try Attachment(name: name, data: data, mime: clip.mime)
            guard item.fingerprint == clip.fingerprint else { throw LumaError("The file changed during download.") }
            return item
        }
        let request = try fileRequest("/" + clip.id)
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw Unauthorized() }
        guard status == 200, response.expectedContentLength == Int64(size) else {
            throw LumaError("This attachment is no longer available. Refresh history.")
        }
        var data = Data()
        data.reserveCapacity(size)
        for try await byte in bytes {
            guard data.count < size else { throw LumaError("The attachment size changed.") }
            data.append(byte)
        }
        guard data.count == size else { throw LumaError("The download was interrupted.") }
        return try Attachment(name: name, data: data, mime: clip.mime)
    }

    func schedule(_ change: ScheduleChange) async throws {
        let json: [String: Any]
        switch change {
        case .create(let draft):
            json = [
                "op": "create", "goalId": draft.goalID, "firstAt": draft.timestamp,
                "name": draft.name, "cadence": draft.cadence.rawValue, "timeZone": draft.zone,
                "minutes": draft.cadence == .interval ? draft.minutes : 0
            ]
        case let .update(operation, id):
            json = ["op": operation.rawValue, "id": id]
        }
        let response: Acknowledgement = try await request("schedules", json)
        guard response.ok else { throw LumaError("The coordinator couldn’t update this schedule.") }
    }

    func share(_ grant: DeviceShare) async throws {
        let response: Acknowledgement = try await request("shares", [
            "deviceId": grant.deviceId, "accountId": grant.accountId, "capabilities": grant.capabilities
        ])
        guard response.ok else { throw LumaError("Couldn’t change sharing for this iPhone.") }
    }

    func unpair() async throws {
        let response: Acknowledgement = try await request("unpair", [:])
        guard response.ok else { throw LumaError("The coordinator couldn’t remove this device.") }
    }
}
