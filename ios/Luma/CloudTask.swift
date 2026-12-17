import CryptoKit
import Foundation

/// One task and its authenticated reply. The relay sees only the routing credential and box.
struct CloudTask {
    private static let limit = 1_048_576
    private static let invalid = LumaError("Couldn’t verify the Luma sync reply. Check activity before sending again.")
    private let key: SymmetricKey
    private let pin: String
    private let identifier = UUID().uuidString.lowercased()
    let body: Data

    init(path: String, json: [String: Any]?, token: String?, pin: String) throws {
        guard pin.wholeMatch(of: /[a-f0-9]{64}/) != nil else { throw Self.invalid }
        self.pin = pin
        var packet: [String: Any] = [
            "request": identifier, "at": Int64(Date.now.timeIntervalSince1970 * 1000), "data": json ?? [:]
        ]
        let secret: String
        if path == "pair" {
            guard token == nil, let code = json?["code"] as? String,
                  code.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil else { throw Self.invalid }
            secret = code
            packet["op"] = "pair"
        } else {
            guard let token, !token.isEmpty else { throw Self.invalid }
            secret = token
            packet["token"] = token
            switch path {
            case "state", "resources", "ask", "sessions", "clipboard", "placement", "shares", "unpair", "destinations", "goals", "schedules":
                packet["op"] = path
            default:
                guard let match = path.wholeMatch(of: /jobs\/([A-Za-z0-9_-]+)\/resolve/) else {
                    throw LumaError("This request is unavailable over Luma sync.")
                }
                packet["op"] = "resolve"
                packet["id"] = String(match.1)
            }
        }
        key = SymmetricKey(data: SHA256.hash(data: Data(secret.utf8)))
        let clear = try JSONSerialization.data(withJSONObject: packet, options: .withoutEscapingSlashes)
        let sealed = try AES.GCM.seal(clear, using: key, authenticating: Data(("luma.task.v1:request:" + pin).utf8))
        guard let combined = sealed.combined else { throw Self.invalid }
        let box = Self.encode(combined)
        let file = path == "clipboard" && json?["op"] as? String == "write"
        let longChat = path == "ask" && box.utf8.count > 32_768
        guard box.utf8.count <= (file ? 760_000 : longChat ? 96 * 1024 : 32_768) else { throw LumaError("Shorten this Luma sync request.") }
        body = try JSONSerialization.data(withJSONObject: ["op":file ? "clipFile" : longChat ? "chatMessage" : "send", "pin":pin, "box":box])
    }

    static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func decode(_ box: String) -> Data? {
        let base64 = box.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let padded = base64 + String(repeating: "=", count: (4 - base64.utf8.count % 4) % 4)
        guard let bytes = Data(base64Encoded: padded), encode(bytes) == box else { return nil }
        return bytes
    }

    private struct Envelope: Decodable { let box: String }
    private struct Response: Decodable { let request: String; let status: Int }

    func open(_ data: Data) throws -> (Int, Data) {
        guard data.count <= Self.limit,
              let box = try? JSONDecoder().decode(Envelope.self, from: data).box else { throw Self.invalid }
        guard let combined = Self.decode(box),
              let sealed = try? AES.GCM.SealedBox(combined: combined),
              let clear = try? AES.GCM.open(sealed, using: key, authenticating: Data(("luma.task.v1:response:" + pin).utf8)),
              let response = try? JSONDecoder().decode(Response.self, from: clear),
              response.request == identifier, (100...599).contains(response.status),
              let fields = try? JSONSerialization.jsonObject(with: clear) as? [String: Any],
              let payload = fields["data"] as? [String: Any] else { throw Self.invalid }
        return (response.status, try JSONSerialization.data(withJSONObject: payload))
    }

    func send(using session: URLSession, delegate: URLSessionTaskDelegate) async throws -> (Int, Data) {
        var request = URLRequest(url: URL(string: Invitation.cloudOrigin + "/api/tasks")!)
        request.httpMethod = "POST"
        request.httpBody = body
        request.timeoutInterval = 50
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (bytes, response) = try await session.bytes(for: request, delegate: delegate)
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url == request.url, http.expectedContentLength <= Self.limit else {
            // The relay's HTTP status alone can never revoke a pairing.
            throw Self.invalid
        }
        var data = Data()
        for try await byte in bytes {
            guard data.count < Self.limit else { throw Self.invalid }
            data.append(byte)
        }
        return try open(data)
    }
}

extension Attachment {
    var fingerprint: String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}

struct ClipChunk: Decodable {
    static let limit = 393_216
    let id: String
    let offset: Int
    let bytes: String

    func append(to data: inout Data, for clip: Clip) throws {
        guard id == clip.id, offset == data.count, let size = clip.size, size <= Attachment.limit,
              offset < size, bytes.utf8.count <= Self.limit * 4 / 3,
              let block = CloudTask.decode(bytes), (1...min(Self.limit, size - offset)).contains(block.count) else {
            throw LumaError("Unexpected attachment data. Refresh history and try again.")
        }
        data.append(block)
    }
}
