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
            case "state", "resources", "ask", "sessions", "placement", "shares", "unpair", "destinations", "goals", "schedules":
                packet["op"] = path
            default:
                guard let match = path.wholeMatch(of: /jobs\/([A-Za-z0-9_-]+)\/resolve/) else {
                    throw LumaError("Luma sync supports tasks only. Pair directly for shared clipboard history.")
                }
                packet["op"] = "resolve"
                packet["id"] = String(match.1)
            }
        }
        key = SymmetricKey(data: SHA256.hash(data: Data(secret.utf8)))
        let clear = try JSONSerialization.data(withJSONObject: packet)
        let sealed = try AES.GCM.seal(clear, using: key, authenticating: Data(("luma.task.v1:request:" + pin).utf8))
        guard let combined = sealed.combined else { throw Self.invalid }
        let box = Self.encode(combined)
        guard box.utf8.count <= 32768 else { throw LumaError("Shorten this Luma sync request.") }
        body = try JSONSerialization.data(withJSONObject: ["op":"send", "pin":pin, "box":box])
    }

    private static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private struct Envelope: Decodable { let box: String }
    private struct Response: Decodable { let request: String; let status: Int }

    func open(_ data: Data) throws -> (Int, Data) {
        guard data.count <= Self.limit,
              let box = try? JSONDecoder().decode(Envelope.self, from: data).box else { throw Self.invalid }
        let base64 = box.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let padded = base64 + String(repeating: "=", count: (4 - base64.utf8.count % 4) % 4)
        guard let combined = Data(base64Encoded: padded), Self.encode(combined) == box,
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
