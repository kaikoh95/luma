import AppKit
import Foundation

enum LocalServer {
    // A variable only so that a test can use a free port. Nothing else sets it.
    static var origin = URL(string: "http://127.0.0.1:9043/")!
    static func linked(_ url: URL?) -> Bool {
        guard owns(url), let path = url?.path else { return false }
        return path == "/linked" || path.hasPrefix("/linked/")
    }
    static func owns(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
            && url.user == nil && url.password == nil
    }
}

struct StartupError: Error, LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

/// The card of one press, as the hub gives it.
struct PressCard: Decodable, Equatable {
    struct Line: Decodable, Equatable {
        let label: String
        let text: String
    }
    let handoff, digest, title: String
    let label: String?
    let lines: [Line]
    let files: [String]
    /// A job card alone: the word on the button and, from the app, the approval page.
    var yes: String? = nil
    var approve: String? = nil
}

@MainActor
protocol PressHub: AnyObject {
    var ready: Bool { get }
    func pressCard(_ handoff: String) async throws -> PressCard
    func press(_ card: PressCard, approve: Bool) throws
}

@MainActor
final class Hub: PressHub {
    /// Only the aggregate setup hints from the existing approval poll reach
    /// the permission guide. It has no account identifiers or control API.
    struct SetupStatus: Equatable {
        enum Agent: String, Decodable { case off, ready, local, external }
        let screenAccounts: Int?
        let agent: Agent?
        let linked: Bool
        var trustedSession: String? = nil
        var screenRequest: String? = nil
        var screenPaired: Bool? = nil
        var clipboard: ClipWanted? = nil
        var quit: Bool? = nil
        var login: Bool? = nil
    }
    struct ClipWanted: Decodable, Equatable { let text, media: Bool }
    struct ClipRoute: Decodable, Sendable {
        struct Local: Decodable, Sendable { let text, media: Bool }
        struct Linked: Decodable, Sendable {
            let id, key: String
            let autoMedia: Bool
        }
        let local: Local
        var linked: Linked? = nil
    }
    struct ScreenPermissions: Decodable, Equatable {
        let screenRecording: Bool
        let accessibility: Bool
        let postEvent: Bool
    }
    /// A program that asks to use Luma.
    struct Asking: Decodable, Equatable { let connection, name: String }
    typealias Status = (pending: Int, sharing: Bool, setup: SetupStatus, working: Int, waiting: Int,
                        asking: [Asking])
    private final class LoopbackOnly: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        func urlSession(_ session:URLSession, task:URLSessionTask, willPerformHTTPRedirection response:HTTPURLResponse,
                        newRequest request:URLRequest, completionHandler:@escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
    private lazy var hostClient: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.urlCache = nil
        config.httpCookieStorage = nil
        return URLSession(configuration:config,delegate:LoopbackOnly(),delegateQueue:nil)
    }()
    private let process = Process()
    private let parentPipe = Pipe()
    private let instance = UUID().uuidString
    private let token = UUID().uuidString
    // The dashboard knows the local bearer, but never this native-only proof.
    private let permissionsProof = UUID().uuidString
    private(set) var ready = false
    var stopped: (() -> Void)?

    func localRequest(_ path: String) -> URLRequest {
        var request = URLRequest(url:LocalServer.origin.appendingPathComponent("v1/"+path),cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:45)
        request.setValue("Bearer "+token,forHTTPHeaderField:"Authorization")
        return request
    }

    /// The plain address. The page asks for its key, and no address holds one.
    var dashboard: URL { LocalServer.origin }

    private let linkKey, wrapKey: (() -> Data?)?
    init(linkKey: (() -> Data?)? = nil, wrapKey: (() -> Data?)? = nil) {
        self.linkKey = linkKey
        self.wrapKey = wrapKey
    }

    /// The page's key, for the main frame of a dashboard page of the hub and for nothing else.
    func dashboardKey(mainFrame: Bool, url: URL?, dashboard: (URL?) -> Bool) -> [String: String]? {
        mainFrame && LocalServer.owns(url) && dashboard(url) ? ["key": token] : nil
    }

    /// An address for a browser. Its code works once.
    func dashboardCode() async throws -> URL {
        struct Reply: Decodable { let code: String }
        let data = try await hostData("dashboard-code", body: Data("{}".utf8))
        var components = URLComponents(url: LocalServer.origin, resolvingAgainstBaseURL: false)!
        components.fragment = "code=" + (try JSONDecoder().decode(Reply.self, from: data)).code
        return components.url!
    }

    func start(bundle: Bundle = .main) async throws {
        let key = linkKey?(), wrapping = wrapKey?()
        guard let resources = bundle.resourceURL else {
            throw StartupError("Luma’s application resources are missing. Rebuild the app.")
        }
        let bundled = resources.appendingPathComponent("node")
        let root: URL
        if FileManager.default.isExecutableFile(atPath: bundled.path) {
            root = resources
            process.executableURL = bundled
        } else {
            // In a development build, open the live hub and web UI from the source tree.
            root = bundle.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent()
            let path = try String(contentsOf: resources.appendingPathComponent("node-path"), encoding: .utf8)
            process.executableURL = URL(fileURLWithPath: path.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        let script = root.appendingPathComponent("hub/server.js")
        guard FileManager.default.isReadableFile(atPath: script.path) else {
            throw StartupError("Can’t locate the hub. Keep the development app in mac/bin, or build with --bundle.")
        }
        process.currentDirectoryURL = root
        // Without the flag another program of the same user can open the hub's
        // debugger with a signal, and then a press proves nothing.
        process.arguments = ["--no-maglev-osr", "--disable-sigusr1", script.path]
        process.standardInput = parentPipe
        // A press into a hub that has gone must fail, not end the app.
        _ = fcntl(parentPipe.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.environment = [
            "HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory(),
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
            // Programs that the hub starts look their own sign-in up by this name.
            "USER": NSUserName(), "LOGNAME": NSUserName(),
            "LUMA_MAC": "1"
        ]
        if let home = ProcessInfo.processInfo.environment["LUMA_HOME"], home.hasPrefix("/") {
            process.environment?["LUMA_HOME"] = home
        }
        process.terminationHandler = { [weak self] _ in
            Task { @MainActor in
                guard let self, self.ready else { return }
                self.ready = false
                self.stopped?()
            }
        }
        try process.run()
        // The one place the hub gets its secrets: the pipe that only the app holds. linkKey and wrapKey are
        // written as null where there is none. A hub that has already gone is found by the health check.
        let line: [String: Any] = ["type": "start", "token": token, "proof": permissionsProof,
                                   "instance": instance, "linkKey": key?.base64EncodedString() ?? NSNull(),
                                   "wrapKey": wrapping?.base64EncodedString() ?? NSNull()]
        var start = try JSONSerialization.data(withJSONObject: line)
        start.append(0x0A)
        try? parentPipe.fileHandleForWriting.write(contentsOf: start)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 0.75
        config.connectionProxyDictionary = [:]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let url = LocalServer.origin.appendingPathComponent("health")
        let deadline = Date().addingTimeInterval(15)
        while process.isRunning && Date() < deadline {
            if let (_, raw) = try? await session.data(from: url),
               let response = raw as? HTTPURLResponse,
               LocalServer.owns(response.url), response.statusCode == 200 {
                guard response.value(forHTTPHeaderField: "X-Luma-Instance") == instance else {
                    throw StartupError("Another service is using port 9043. Stop any running Luma hub before retrying.")
                }
                guard process.isRunning else { break }
                ready = true
                return
            }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        throw StartupError("The local hub didn’t start. Check ports 9043 and 9044 and make sure another copy of Luma isn’t running.")
    }

    // WebKit may throttle a hidden window. Use one native poll for all menu
    // counts, setup hints and sharing status, without downloading the workspace.
    func pendingCount() async throws -> Int { try await status().pending }

    func status(virtualDisplay: String? = nil, permissionReview: String? = nil, recording: Bool = false,
                login: String? = nil) async throws -> Status {
        try Self.decodeStatus(await hostData("status", virtualDisplay: virtualDisplay, permissionReview: permissionReview,
                                            recording: recording, login: login))
    }

    func screenPermissions() async throws -> ScreenPermissions {
        try JSONDecoder().decode(ScreenPermissions.self, from: await hostData("permissions"))
    }

    struct ScreenPairings: Decodable, Equatable {
        struct Device: Decodable, Equatable, Identifiable {
            let id, name, platform: String
            let trusted: Bool
            var requestId: String? = nil
            var requests: Bool? = nil
            // A web pairing's kind ("workspace" or "link") and the date it was made. Older rows have no date.
            var kind: String? = nil
            var paired: String? = nil

            var detail: String {
                let what = kind == "workspace" ? "This workspace" : kind == "link" ? "Private link" :
                    platform == "web" ? "Signed-in workspace" : platform == "coordinator" ? "Linked coordinator" : platform
                let reader = ISO8601DateFormatter()
                reader.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                guard let paired, let date = reader.date(from: paired) else { return what }
                return what + " · paired " + date.formatted(date: .abbreviated, time: .shortened)
            }
        }
        let devices: [Device]
        let requests: Bool
        // The owner's browser links that are not verified: named, with nothing to press.
        struct Unverified: Decodable, Equatable, Identifiable { let id, name: String }
        var unverified: [Unverified]? = nil
    }

    func screenPairings() async throws -> ScreenPairings {
        try JSONDecoder().decode(ScreenPairings.self, from: await hostData("trust"))
    }
    func trust(_ device: ScreenPairings.Device, enabled: Bool) async throws {
        var change: [String: Any] = ["deviceId": device.id, "enabled": enabled]
        if enabled, let request = device.requestId { change["requestId"] = request }
        let body = try JSONSerialization.data(withJSONObject: change)
        _ = try await hostData("trust", body: body)
    }
    // Preparing a display never acknowledges the Stop panel or authorizes
    // capture. The coordinator rechecks this exact grant and helper access.
    func approvedDisplay(_ id:String) async throws -> String {
        struct Reply:Decodable { let ok:Bool; let id:String }
        let data = try await hostData("display-ready",body:JSONEncoder().encode(["id":id]))
        let result = try JSONDecoder().decode(Reply.self,from:data)
        guard result.ok, result.id == id else { throw StartupError("Screen access changed.") }
        return result.id
    }
    func acknowledgeIndicator(_ id: String) async throws {
        _ = try await hostData("indicator", body: JSONEncoder().encode(["id": id]))
    }

    /// A text that was copied on this Mac. The hub decides where it goes.
    func clip(_ text: String) async throws {
        _ = try await hostData("clip", body: JSONEncoder().encode(["text": text]), timeout: 45)
    }
    func clipRoute() async throws -> ClipRoute {
        try JSONDecoder().decode(ClipRoute.self, from: await hostData("clip-route", body: Data("{}".utf8),
                                                                                  timeout: 15))
    }

    func pressCard(_ handoff: String) async throws -> PressCard {
        try JSONDecoder().decode(PressCard.self, from: await hostData("card/" + handoff))
    }

    /// The pipe to the hub that the app started is the proof of the owner.
    /// The caller has asked macOS first. Nothing here is logged.
    func press(_ card: PressCard, approve: Bool) throws {
        struct Press: Encodable {
            let type, handoff, digest, decision: String
            let shown: [String]
        }
        guard ready, process.isRunning else { throw StartupError("Hub unavailable.") }
        var line = try JSONEncoder().encode(Press(type: "press", handoff: card.handoff, digest: card.digest,
                                                  decision: approve ? "approve" : "decline", shown: card.files))
        line.append(0x0A)
        try parentPipe.fileHandleForWriting.write(contentsOf: line)
    }

    // Local app tasks require the native-only proof, never the dashboard bearer alone.
    func appTask(_ payload:[String:String]) async throws -> Data {
        try await hostData("app-task", body:JSONEncoder().encode(payload),
                           timeout:payload["op"] == "preview" ? 6 : 3)
    }
    private func hostData(_ name: String, body: Data? = nil, timeout:TimeInterval = 3,
                          virtualDisplay: String? = nil, permissionReview: String? = nil,
                          recording: Bool = false, login: String? = nil) async throws -> Data {
        guard ready, process.isRunning else { throw StartupError("Hub unavailable.") }
        var request = localRequest("host/" + name)
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if name == "status" {
            request.setValue(permissionsProof, forHTTPHeaderField: "X-Luma-Host")
            request.setValue(virtualDisplay, forHTTPHeaderField: "X-Luma-Virtual-Display")
            request.setValue(permissionReview, forHTTPHeaderField: "X-Luma-Mac-Permission-Review")
            request.setValue(recording ? "1" : nil, forHTTPHeaderField: "X-Luma-Recording")
            request.setValue(login, forHTTPHeaderField: "X-Luma-Login")
            let desktopIssue = ShareDisplay.consoleIssue ?? (NSApp.isProtectedDataAvailable ? nil : .consoleUnavailable)
            request.setValue(desktopIssue?.reason ?? "ready", forHTTPHeaderField: "X-Luma-Desktop-Block")
        } else {
            request.setValue("Bearer \(token).\(permissionsProof)", forHTTPHeaderField: "Authorization")
        }
        request.timeoutInterval = timeout
        let (data, response) = try await hostClient.data(for: request)
        guard ready, process.isRunning, let reply = response as? HTTPURLResponse,
              reply.statusCode == 200, reply.url == request.url else { throw StartupError("Hub unavailable.") }
        return data
    }

    static func decodeStatus(_ data: Data) throws -> Status {
        struct Summary: Decodable {
            let pending: Int
            let sharing: Bool
            let screenAccounts: Int?
            let agent: SetupStatus.Agent?
            let linked: Bool
            let working: Int
            let waiting: Int
            let trustedSession: String?
            let screenRequest: String?
            let screenPaired: Bool?
            let asking: [Asking]?
            let clipboard: ClipWanted?
            let quit: Bool?
            let login: Bool?
        }
        if let status = try? JSONDecoder().decode(Summary.self, from: data) {
            guard status.pending >= 0, status.working >= 0, status.waiting >= 0,
                  (status.screenAccounts ?? 0) >= 0 else { throw StartupError("Invalid coordinator counts.") }
            let setup = SetupStatus(screenAccounts: status.screenAccounts, agent: status.agent, linked: status.linked,
                                    trustedSession: status.trustedSession, screenRequest: status.screenRequest,
                                    screenPaired: status.screenPaired, clipboard: status.clipboard, quit: status.quit,
                                    login: status.login)
            return (status.pending, status.sharing, setup, status.working, status.waiting, status.asking ?? [])
        }
        // An old snapshot can still describe setup and pending requests, but
        // never infer active work from job or approval status.
        struct Snapshot: Decodable {
            struct Assistance: Decodable {
                struct Session: Decodable { let active: Bool }
                let available: Bool?
                let accounts: [String]?
                let session: Session?
            }
            let assistance: Assistance?
            struct Agent: Decodable { let enabled: Bool; let external: Bool? }
            let agent: Agent?
            struct Job: Decodable { let target: String; let status: String }
            struct Peer: Decodable { let pending:Int }
            let linkedMac: Peer?
            let jobs: [Job]
        }
        let state = try JSONDecoder().decode(Snapshot.self, from: data)
        let requests = state.jobs.filter { $0.target == "mac" && $0.status == "pending" }.count
        let approval = state.assistance?.session?.active == false ? 1 : 0
        let agent = state.agent.map { value -> SetupStatus.Agent in
            if !value.enabled { return .off }
            guard let external = value.external else { return .ready }
            return external ? .external : .local
        }
        let setup = SetupStatus(screenAccounts: state.assistance?.available == true ? state.assistance?.accounts?.count : nil,
                                agent: agent, linked: state.linkedMac != nil)
        return (requests + (state.linkedMac?.pending ?? 0) + approval, state.assistance?.session?.active == true, setup, 0, 0, [])
    }

    func stop() {
        hostClient.invalidateAndCancel()
        ready = false
        try? parentPipe.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
    }
}
