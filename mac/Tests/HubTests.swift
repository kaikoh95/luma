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
        await pressRule()
        // press-tests.sh stops here: what follows needs a built app.
        if CommandLine.arguments.contains("--press") { return }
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

    // The rule of the message lumaPress. No web view, hub or browser: all three actions are made up.
    static func pressRule() async {
        let id = "press_abcdefgh12345678", good = "https://portal.test/approve#abc"
        var address: String? = good, handoff = id, fails = false, word = "sent"
        var opened: [String] = [], read: [String] = [], browsed: [String] = []
        func reply(_ body: Any, main: Bool = true, path: String = "/",
                   from origin: URL = LocalServer.origin) async -> [String: String] {
            await PressMessage.reply(
                mainFrame: main, url: URL(string: path, relativeTo: origin)?.absoluteURL,
                dashboard: { $0?.path == "/" || LocalServer.linked($0) }, body: body,
                open: { opened.append($0); return word },
                card: { asked in
                    read.append(asked)
                    if fails { throw StartupError("No card.") }
                    return PressCard(handoff: handoff, digest: "d", title: "t", label: nil, lines: [], files: [],
                                     yes: "Approve", approve: address)
                },
                browse: { browsed.append($0.absoluteString); return true })
        }
        let no = ["outcome": "unavailable"], sent = ["outcome": "sent"]

        var title = "HubTests calls the function of Dashboard.swift: the message from another frame, another origin, a page that is no dashboard, with an unknown field or a wrong ID: unavailable, and nothing opens"
        print("test: \(title)")
        for verb in ["press", "approve"] {
            let frame = await reply([verb: id], main: false)
            let origin = await reply([verb: id], from: URL(string: "http://127.0.0.1:9044/")!)
            let page = await reply([verb: id], path: "/install")
            precondition(frame == no && origin == no && page == no, title)
            for body: Any in [[verb: id, "url": good], [verb: "hand_short"], [verb: id + "\n"],
                              [verb: "other_abcdefgh"], [verb: 7], [verb + "x": id], [String: Any](), verb] {
                let answer = await reply(body)
                precondition(answer == no, title)
            }
        }
        precondition(opened.isEmpty && read.isEmpty && browsed.isEmpty, title)
        for outcome in ["sent", "cancelled", "interrupted", "busy", "unavailable"] {
            word = outcome
            let answer = await reply(["press": id], path: "/linked")
            precondition(answer == ["outcome": outcome], title)
        }
        precondition(opened.count == 5 && opened.allSatisfy { $0 == id } && browsed.isEmpty, title)

        title = "approve opens only the address that the hub gave for that ID, https with /approve and a fragment, through a made-up opener"
        print("test: \(title)")
        let first = await reply(["approve": id])
        precondition(first == sent && read == [id] && browsed == [good], title)
        for bad in [nil, "", "http://portal.test/approve#abc", "https://portal.test/approve",
                    "https://portal.test/approve#", "https://portal.test/other#abc",
                    "https://portal.test/approve/x#abc", "https:///approve#abc", "javascript:alert(1)"] {
            address = bad
            let answer = await reply(["approve": id])
            precondition(answer == no, title)
        }
        address = good
        handoff = "press_zzzzzzzzzzzz"
        let other = await reply(["approve": id])
        fails = true
        let failed = await reply(["approve": id])
        precondition(other == no && failed == no && browsed == [good], title)
    }
}
