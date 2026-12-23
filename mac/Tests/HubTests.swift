import AppKit

@main
@MainActor
struct HubTests {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                try await run()
                exit(EXIT_SUCCESS)
            } catch {
                FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
                exit(EXIT_FAILURE)
            }
        }
        app.run()
    }

    static func run() async throws {
        // Use a temporary data directory. No requests are approved and no LAN listener is opened.
        guard let home = ProcessInfo.processInfo.environment["LUMA_HOME"],
              home.contains("LumaTests."), let app = Bundle(path: "bin/Luma.app") else {
            throw StartupError("Run via test.sh --hub after building Luma.")
        }
        let hub = Hub()
        defer { hub.stop() }
        try await hub.start(bundle: app)
        if CommandLine.arguments.contains("--web") { try await WebSmoke.check(hub) }
        let session = URLSession(configuration: .ephemeral)
        func request(_ route: String, _ body: [String: String]? = nil) async throws -> [String: Any] {
            var req = hub.localRequest(String(route.dropFirst("v1/".count)))
            if let body {
                req.httpMethod = "POST"
                req.addValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = try JSONEncoder().encode(body)
            }
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw StartupError("Unexpected response to \(route)")
            }
            return json
        }
        let address = try await hub.dashboardCode()
        precondition(LocalServer.owns(address) && address.fragment?.hasPrefix("code=") == true,
                     "the app's own call gets an address with a code")
        let state = try await request("v1/state")
        precondition(state["self"] as? String == "mac")
        let ask = try await request("v1/ask", ["text": "note Disposable test", "target": "mac"])
        guard let job = ask["job"] as? [String: Any], job["status"] as? String == "pending",
              let id = job["id"] as? String else { throw StartupError("Expected pending note") }
        let pendingCount = try await hub.pendingCount()
        precondition(pendingCount == 1)
        let receipt = try await request("v1/jobs/\(id)/resolve", ["status": "declined"])
        precondition((receipt["job"] as? [String: Any])?["status"] as? String == "declined")
        let afterCount = try await hub.pendingCount()
        precondition(afterCount == 0)
        print("Hub startup, instance verification, authenticated state, approval count, proposal and decline passed.")
    }
}
