import Foundation
import Network
import UniformTypeIdentifiers

struct LumaError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
    static let revoked = LumaError("This iPhone is no longer paired. Scan a fresh code from your Mac.")
}

struct Invitation {
    let base: URL
    let pin: String
    let code: String

    init(_ link: String) throws {
        let invalid = LumaError("Use the full pairing link from your Mac.")
        let raw = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard raw.count <= 2048,
              let parts = URLComponents(string: raw), parts.scheme == "luma", parts.host == "pair",
              parts.user == nil, parts.password == nil, parts.port == nil,
              parts.fragment == nil, parts.path.isEmpty, let items = parts.queryItems else { throw invalid }
        func field(_ name: String) -> String? {
            let matches = items.filter { $0.name == name }
            return matches.count == 1 ? matches.first?.value : nil
        }
        guard let origin = field("url"), let base = URLComponents(string: origin),
              base.scheme == "https", base.user == nil, base.password == nil,
              base.path.isEmpty || base.path == "/", base.query == nil, base.fragment == nil,
              let host = base.host, Self.local(host), let port = base.port, (1...65535).contains(port),
              let url = base.url,
              let pin = field("pin"), pin.wholeMatch(of: /[0-9a-f]{64}/) != nil,
              let code = field("code"), code.wholeMatch(of: /[A-Za-z0-9_-]{1,512}/) != nil
        else { throw invalid }
        self.base = url
        self.pin = pin
        self.code = code
    }

    static func local(_ host: String) -> Bool {
        guard let ip = IPv4Address(host) else { return false }
        let octets = ip.rawValue
        switch (octets[0], octets[1]) {
        case (10, _), (127, _), (172, 16...31), (192, 168), (100, 64...127), (169, 254):
            return true
        default: return false
        }
    }
}

struct Connection: Codable, Equatable {
    let base: URL
    let pin: String
    let token: String
    let id: String

    func moving(to address: String) throws -> Self {
        let host = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Invitation.local(host), var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else { throw LumaError("Enter the hub’s local or Tailscale IPv4 address.") }
        parts.host = host
        guard let url = parts.url else { throw LumaError("Invalid address.") }
        return Self(base: url, pin: pin, token: token, id: id)
    }
}

struct Account: Decodable, Identifiable {
    let id, name, role: String
}

struct DeviceShare: Codable {
    let deviceId, accountId: String
    let capabilities: [String]
}

struct Device: Decodable, Identifiable {
    let id: String
    let name: String
    let platform: String
    let online: Bool
    let capabilities: [String]
    let accountId, accountName: String?
    let shared: Bool?

    func displayName(selfID: String) -> String {
        if id == selfID { return "This iPhone" }
        let title = id == "mac" ? "Mac" : name
        if shared == true {
            return (accountName ?? "Shared") + " · " + (id == "mac" && name == "This Mac" ? "Mac" : name)
        }
        return title
    }

    var symbol: String {
        switch platform {
        case "macos": "laptopcomputer"
        case "windows": "desktopcomputer"
        case "ios": "iphone"
        default: "smartphone"
        }
    }
}

struct Job: Decodable, Identifiable, Equatable {
    let id: String
    let from: String
    let fromAccountName: String?
    let fromDeviceName: String?
    let target: String
    let text: String
    let action: String
    let value: String
    let summary: String
    let status: String
    let result: String
    let createdAt: String

    func isClaim(of original: Job, by device: String) -> Bool {
        status == "running" && original.status == "pending" && target == device &&
        id == original.id && from == original.from && target == original.target &&
        action == original.action && value.utf8.elementsEqual(original.value.utf8)
    }
}

struct Clip: Decodable, Identifiable {
    let id: String
    let from: String
    let text: String
    let createdAt: String
    let kind, mime, name: String?
    let size: Int?
    var isText: Bool { kind == nil || kind == "text" }
}

struct Attachment: Sendable {
    static let limit = 32 * 1024 * 1024
    let name: String
    let data: Data
    let mime: String

    init(name: String, data: Data, mime: String? = nil) throws {
        guard (1...Self.limit).contains(data.count) else { throw LumaError("Choose a file between 1 byte and 32 MiB.") }
        let file = name.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !file.isEmpty, !file.hasPrefix("."), file.utf8.count <= 240,
              file.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:").union(.controlCharacters).union(.illegalCharacters)) == nil
        else { throw LumaError("Choose a shorter file name without path separators.") }
        self.name = file
        self.data = data
        let inferred = UTType(filenameExtension: (file as NSString).pathExtension)?.preferredMIMEType
        self.mime = mime ?? inferred ?? "application/octet-stream"
    }

    static func read(_ url: URL, name: String? = nil) throws -> Self {
        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true else { throw LumaError("Choose a single file.") }
        if let size = info.fileSize, size > limit { throw LumaError("Choose a file up to 32 MiB.") }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let bytes = try file.read(upToCount: limit + 1) ?? Data()
        return try Self(name: name ?? url.lastPathComponent, data: bytes)
    }
}

enum ClipboardChange: Sendable {
    case enabled(Bool)
    case share(String)
    case delete(String)
}

struct GoalStep: Decodable {
    let kind, title, state: String
    let detail, jobId, target: String?
}

struct Goal: Decodable, Identifiable {
    let id, mode, brief, target, state, createdAt: String
    let steps: [GoalStep]
    let index: Int
    var current: GoalStep? { steps.indices.contains(index) ? steps[index] : nil }
    var schedulable: Bool { ["planned", "review", "complete"].contains(state) }
    var finished: Bool { state == "cancelled" || state == "complete" }
    var finalDraft: String? { steps.first { $0.kind == "revise" && $0.state == "done" }?.detail }
}

enum GoalOperation: String, Identifiable {
    case start, retry, accept, cancel, remove
    var id: String { rawValue }
}

enum GoalChange: Sendable {
    case create(mode: String, brief: String, target: String)
    case update(GoalOperation, id: String)
}

struct Schedule: Decodable, Identifiable {
    let id, name, goalId, nextAt, lastAt, lastResult, lastGoalId, status, cadence, timeZone: String
    let minutes: Int
    let autoRun: Bool

    var nextDate: Date? {
        try? Date(nextAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
}

enum Cadence: String, CaseIterable {
    case once, interval, daily, weekdays, weekly

    var title: String {
        switch self {
        case .once: "Once"
        case .interval: "Interval"
        case .daily: "Daily"
        case .weekdays: "Weekdays"
        case .weekly: "Weekly"
        }
    }
}

struct ScheduleDraft: Sendable {
    let name, goalID: String
    let firstAt: Date
    let cadence: Cadence
    let minutes: Int
    let zone: String

    var timestamp: String { firstAt.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
}

enum ScheduleOperation: String {
    case pause, resume, run, remove
}

enum ScheduleChange: Sendable {
    case create(ScheduleDraft)
    case update(ScheduleOperation, id: String)
}

struct UsageTotals: Decodable {
    let requests: Int
    let calls: Int
    let input: Int
    let output: Int
    let cost: Double
    let failed: Int?
    let ms: Int?

    static let zero = UsageTotals(requests: 0, calls: 0, input: 0, output: 0, cost: 0, failed: 0, ms: 0)
    var tokenCount: Int { input + output }
}

struct UsageEntry: Decodable, Identifiable {
    let id: String
    let category: String
    let updatedAt: String
    let here: Bool?
    let totals: UsageTotals

    private enum CodingKeys: CodingKey { case id, category, updatedAt, here }

    init(from decoder: Decoder) throws {
        let keys = try decoder.container(keyedBy: CodingKeys.self)
        id = try keys.decode(String.self, forKey: .id)
        category = try keys.decode(String.self, forKey: .category)
        updatedAt = try keys.decode(String.self, forKey: .updatedAt)
        here = try keys.decodeIfPresent(Bool.self, forKey: .here)
        totals = try UsageTotals(from: decoder)
    }
}

struct UsageReport: Decodable {
    let total: UsageTotals
    let sessions: [UsageEntry]

    func current(_ id: UUID) -> UsageTotals? {
        sessions.first { $0.here != false && UUID(uuidString: $0.id) == id }?.totals
    }
}

struct Snapshot: Decodable {
    let me: String
    let devices: [Device]
    var jobs: [Job]
    var clipSync: Bool?
    var clips: [Clip]?
    var goals: [Goal]?
    let schedules: [Schedule]?
    let metrics: UsageReport?
    let canThink: Bool?
    let account: Account?
    let accounts: [Account]?
    var shares: [DeviceShare]?

    func target(orSelf current: String) -> String {
        devices.contains { $0.id == current } ? current : me
    }

    func sender(of job: Job) -> String {
        if job.from == me { return "This iPhone" }
        if let name = job.fromAccountName, !name.isEmpty {
            return name + " · " + (job.fromDeviceName ?? "Device")
        }
        return devices.first { $0.id == job.from }?.displayName(selfID: me) ?? "Another device"
    }

    func grant(to accountID: String) -> Set<String> {
        let share = shares?.first { $0.accountId == accountID && $0.deviceId == me }
        return Set(share?.capabilities ?? [])
    }

    enum CodingKeys: String, CodingKey {
        case me = "self", devices, jobs, clipSync, clips, goals, canThink, account, accounts, shares, schedules, metrics
    }
}

struct Reply: Decodable {
    let reply: String
    let job: Job?
}

enum Command {
    static let capabilities = ["note", "timer", "open_url", "maps", "clipboard", "reminder"]
    case note(String), timer(Int), open(URL), maps(URL), clipboard(String), reminder(String)

    init(action: String, value: String) throws {
        let invalid = LumaError("This iPhone can’t run that request.")
        guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              value.utf8.count <= 16_384 else { throw invalid }
        switch action {
        case "timer":
            guard let seconds = Int(value), (1...86400).contains(seconds) else { throw invalid }
            self = .timer(seconds)
        case "note": self = .note(value)
        case "clipboard": self = .clipboard(value)
        case "reminder": self = .reminder(value)
        case "open_url":
            guard let parts = URLComponents(string: value),
                  parts.scheme?.lowercased() == "https", parts.host?.isEmpty == false,
                  parts.user == nil, parts.password == nil, let url = parts.url else { throw invalid }
            self = .open(url)
        case "maps":
            var parts = URLComponents()
            parts.scheme = "https"
            parts.host = "maps.apple.com"
            parts.queryItems = [URLQueryItem(name: "q", value: value)]
            guard let url = parts.url else { throw invalid }
            self = .maps(url)
        default: throw invalid
        }
    }

    var label: String {
        switch self {
        case .note: "Save note in Luma"
        case .timer: "Schedule timer notification"
        case .open: "Open HTTPS link"
        case .maps: "Search in Apple Maps"
        case .clipboard: "Replace clipboard"
        case .reminder: "Add to Reminders"
        }
    }
}
