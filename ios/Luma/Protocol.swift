import CryptoKit
import Foundation
import Network
import UniformTypeIdentifiers

struct LumaError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
    static let revoked = LumaError("This iPhone is no longer paired. Scan a fresh code from your coordinator.")
}

struct Invitation {
    static let cloudOrigin = "https://luma.kaikoh.io"
    var cloud: Bool { base.absoluteString == Self.cloudOrigin }
    let base: URL
    let pin: String
    let code: String

    init(_ link: String) throws {
        let invalid = LumaError("Enter a pairing code or the full link from your coordinator.")
        let raw = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard raw.utf8.count <= 2048 else { throw invalid }
        // The short code is for Luma sync only. Derive the routing pin and
        // invitation separately using the coordinator's pairing-code format.
        let compact = raw.filter { !$0.isWhitespace && $0 != "-" }
        if raw.utf8.count <= 1024, compact.wholeMatch(of: /[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{24}/) != nil {
            let key = SymmetricKey(data: Data(compact.uppercased().utf8))
            func derive(_ label: String) -> Data {
                Data(HMAC<SHA256>.authenticationCode(for: Data(("luma.pair.v1:" + label).utf8), using: key))
            }
            base = URL(string: Self.cloudOrigin)!
            pin = derive("pin").map { String(format: "%02x", $0) }.joined()
            code = derive("code").base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: "=", with: "")
            return
        }
        guard let parts = URLComponents(string: raw), parts.scheme == "luma", parts.host == "pair",
              parts.user == nil, parts.password == nil, parts.port == nil,
              parts.fragment == nil, parts.path.isEmpty, let items = parts.queryItems else { throw invalid }
        func field(_ name: String) -> String? {
            let matches = items.filter { $0.name == name }
            return matches.count == 1 ? matches.first?.value : nil
        }
        guard let origin = field("url"), let base = URLComponents(string: origin),
              base.scheme == "https", base.user == nil, base.password == nil,
              base.path.isEmpty || base.path == "/", base.query == nil, base.fragment == nil,
              let host = base.host, let url = base.url,
              let pin = field("pin"), pin.wholeMatch(of: /[0-9a-f]{64}/) != nil,
              let code = field("code"), code.wholeMatch(of: /[A-Za-z0-9_-]{1,512}/) != nil
        else { throw invalid }
        if origin == Self.cloudOrigin {
            guard items.count == 3, code.count == 43, raw.hasPrefix("luma://pair?") else { throw invalid }
        } else {
            guard items.count == 3, Self.local(host), let port = base.port, (1...65535).contains(port) else { throw invalid }
        }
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
    var autoRun: Bool?
    var cloud: Bool { base.absoluteString == Invitation.cloudOrigin }

    // Recheck saved origins before opening a session. A retired portal is never a LAN host.
    var supportedOrigin: Bool {
        if cloud { return true }
        guard let parts = URLComponents(url: base, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.user == nil, parts.password == nil,
              parts.path.isEmpty || parts.path == "/", parts.query == nil, parts.fragment == nil,
              let host = parts.host, let port = parts.port else { return false }
        return Invitation.local(host) && (1...65535).contains(port)
    }

    func moving(to address: String) throws -> Self {
        let host = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard supportedOrigin, !cloud, Invitation.local(host), var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else { throw LumaError("Enter the coordinator’s local or Tailscale IPv4 address.") }
        parts.host = host
        guard let url = parts.url else { throw LumaError("Invalid address.") }
        return Self(base: url, pin: pin, token: token, id: id, autoRun: autoRun)
    }
}

struct Account: Decodable, Identifiable {
    let id, name, role: String
}

struct DeviceShare: Codable {
    let deviceId, accountId: String
    let capabilities: [String]
}

struct Device: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let platform: String
    let online: Bool
    let capabilities: [String]
    let accountId, accountName: String?
    let shared: Bool?

    func displayName(selfID: String) -> String {
        if id == selfID { return "This iPhone" }
        let title = platform == "macos" && name == "This Mac" ? "Mac" : name
        if shared == true {
            return (accountName ?? "Shared") + " · " + title
        }
        return title
    }

    var symbol: String {
        switch platform {
        case "macos": "laptopcomputer"
        case "windows", "linux": "desktopcomputer"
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

    var approvedUntil: Int64?
    var fromAccountId: String?
    var accountRun: Bool?
    var capacityRun: Bool?
    var previewAllowed: Bool?

    var approvalCurrent: Bool {
        guard let approvedUntil, approvedUntil > 0 else { return false }
        let now = Int64(Date.now.timeIntervalSince1970 * 1000)
        return approvedUntil > now && approvedUntil <= now + 90_000
    }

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
    var fingerprint: String?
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

/// Apply the same conservative rules as the Mac for unsolicited copied items.
/// An explicit Paste is reviewed by the person before it enters history.
enum CopiedItemPolicy {
    private static let excluded = [
        "transient", "private", "protected", "sensitive", "concealed", "autogenerated", "org.nspasteboard.marked",
        "com.typeit4me.clipping", "pasteboard generator type",
        "io.kaikoh.luma.local", "org.nspasteboard.source", "agilebits", "1password", "onepassword", "bitwarden",
        "lastpass", "dashlane", "com.apple.passwords", "keepass", "protonpass",
        "enpass", "keychainaccess", "com.keepersecurity"
    ]

    static func permits(_ identifiers: [String]) -> Bool {
        !identifiers.contains { value in
            let normalized = value.lowercased()
            return excluded.contains(where: normalized.contains)
        }
    }

    // Use the provider's typed item. A URL or rich-text representation can
    // accompany a text selection and must never be treated as a file.
    static func fileType(_ identifiers: [String]) -> UTType? {
        let types = identifiers.compactMap { UTType($0) }
        let typedFiles = types.filter { type in
            type.conforms(to: .image) || type.conforms(to: .audiovisualContent) ||
                type.conforms(to: .pdf) || type.conforms(to: .archive) || type.conforms(to: .spreadsheet) ||
                type.conforms(to: .presentation) || ["doc", "docx", "odt", "pages"].contains(type.preferredFilenameExtension ?? "")
        }
        if let file = typedFiles.first(where: { $0.preferredFilenameExtension != nil }) ?? typedFiles.first {
            return file
        }
        guard !types.contains(where: { $0.conforms(to: .url) || $0.conforms(to: .text) }) else { return nil }
        return types.first { $0 == .data }
    }

    static func permitsName(_ name: String?) -> Bool {
        guard let name else { return true }
        let lower = name.lowercased()
        return !name.hasPrefix(".") && !["password", "secret", "private", "passcode", "keychain",
            "recovery", "token", "credential", "id_rsa", "id_ed25519"].contains(where: lower.contains)
            && !["pem", "key", "p12", "pfx", "kdbx", "mobileprovision"].contains((lower as NSString).pathExtension)
    }

    // Marker types carry the strongest signal. These conservative content checks
    // reduce accidental sharing when a source app doesn't set a marker.
    static func permitsText(_ raw: String) -> Bool {
        guard raw.utf16.count <= 1800, !raw.utf8.contains(0) else { return false }
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        let lower = text.lowercased()
        let privateTerms = ["luma://", "127.0.0.1:9043", "password", "passcode",
                            "secret", "private key", "recovery phrase", "seed phrase", "bearer ",
                            "authorization:", "one-time code", "verification code", "otpauth:",
                            "token=", "token:", "token =", "api_key", "apikey", "api key",
                            "api-key", "sessionid", "set-cookie:", "access_token", "file://", "://luma.kaikoh.io/pair"]
        let decoded = lower.removingPercentEncoding?.lowercased() ?? lower
        if privateTerms.contains(where: decoded.contains) { return false }
        let sensitivePatterns = [
            #"^[\s\uFEFF-]*(?:[0-9a-hjkmnp-tv-z][\s\uFEFF-]*){24}$"#,
            #"\b(?:[0-9a-hjkmnp-tv-z]{4}[\s\uFEFF-]*){5}[0-9a-hjkmnp-tv-z]{4}\b"#,
            #"\b(?:\d[ -]?){4,8}\b"#, #"\b(?:\d[ -]?){13,19}\b"#, #"\b\d{3}-\d{2}-\d{4}\b"#,
            #"://[^/\s]+@"#, #"[?#&](?:code|pin|key|auth|sig|signature|jwt|session|access)="#,
            #"[a-zA-Z0-9_+/=-]{30,}"#
        ]
        if sensitivePatterns.contains(where: {
            decoded.range(of: $0, options: .regularExpression) != nil
        }) { return false }
        if !text.contains(where: { $0.isWhitespace }), !lower.hasPrefix("https://"),
           !lower.hasPrefix("http://"), text.count >= 8,
           text.contains(where: { $0.isNumber }), text.contains(where: { $0.isLetter }),
           text.contains(where: { $0.isUppercase || $0.isPunctuation || $0.isSymbol }) {
            return false
        }
        return true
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

    var measured, missingUsage, unavailable, external, unpriced: Int?

    static let zero = UsageTotals(requests: 0, calls: 0, input: 0, output: 0, cost: 0, failed: 0, ms: 0)
    var tokenCount: Int { input + output }
    var tokenLabel: String {
        let missing = missingUsage ?? 0
        if missing > 0 && tokenCount == 0 { return "Tokens unavailable" }
        let estimated = (measured ?? 0) + missing < calls + (unavailable ?? 0)
        return (estimated ? "≈ " : "") + tokenCount.formatted() + " tokens" + (missing > 0 ? " · partial" : "")
    }
    var costLabel: String {
        let partial = (unpriced ?? 0) > 0
        if partial && cost == 0 { return "Unknown" }
        let amount = cost > 0 && cost < 0.000001 ? "< $0.000001" :
            cost.formatted(.currency(code: "USD").precision(.fractionLength(2...6)))
        return ((external ?? 0) > 0 ? "Est. " : "") + amount + (partial ? " + unknown" : "")
    }
}

// Never display free-form service names, endpoint URLs or custom model paths.
struct AIService: Decodable {
    let provider, model: String?
    let enabled, local: Bool?
    var external: Bool { enabled == true && local != true && provider != "commands" }
    var label: String {
        guard enabled == true, provider != "commands" else { return "Built-in commands · AI off" }
        let title: String
        switch provider {
        case "apple": title = "Apple Intelligence"
        case "ollama": title = "Ollama"
        case "ollama-custom": title = "Custom Ollama"
        case "openai": title = "OpenAI"
        case "anthropic": title = "Claude"
        case "gemini": title = "Gemini"
        case "xai": title = "Grok"
        default: title = "AI provider"
        }
        var detail = title
        if let model, ["openai", "anthropic", "gemini", "xai"].contains(provider ?? ""),
           model.wholeMatch(of: /(?:gpt|o1|o3|o4|gemini|claude|grok)-[0-9a-z-]{1,28}(?:\.[0-9a-z-]{1,10})?/) != nil {
            detail += " · " + model
        }
        return (external ? "External AI · " : "On coordinator · ") + detail
    }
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

struct PlacementOffer: Decodable, Identifiable, Equatable {
    let id, original, summary: String
    let alternative: String?
    let autoRun: Bool?
    let expires: Double
    var deadline: Date { Date(timeIntervalSince1970: expires / 1_000) }
}

struct MachinePool: Decodable {
    var offers: [PlacementOffer]
}

// Never retain prompts, model paths or files in the state feed.
struct AgentRun: Decodable, Equatable {
    let usage: RunUsage?
    let rounds: Int
    let liveCursor, stepCount, elapsedMs: Int?
    let startedAt: Date?
    let checkLabel: String?
    let canPause, paused, resume: Bool
    let verified: [String]

    private enum CodingKeys: CodingKey {
        case usage, rounds, live, serial, startedAt, stepCount, elapsedMs, checks
        case canPause, paused, resume, pending, steps
    }
    private struct Step: Decodable {
        let title, state: String
        let jobId: String?
    }
    private enum CheckKey: CodingKey { case total, verified }

    init(from decoder: Decoder) throws {
        let box = try? decoder.container(keyedBy: CodingKeys.self)
        usage = try? box?.decode(RunUsage.self, forKey: .usage)
        rounds = max(0, (try? box?.decode(Int.self, forKey: .rounds)) ?? 0)
        let pausable = (try? box?.decode(Bool.self, forKey: .canPause)) == true
        let resumable = (try? box?.decode(Bool.self, forKey: .resume)) == true
        paused = (try? box?.decode(Bool.self, forKey: .paused)) == true
        if let box, pausable || resumable, (!box.contains(.pending) || (try? box.decodeNil(forKey: .pending)) == true),
           let steps = try? box.decodeIfPresent([Step].self, forKey: .steps) ?? [],
           steps.allSatisfy({ $0.state == "done" || ($0.state == "failed" && $0.jobId == nil) }) {
            canPause = pausable && !paused && !resumable
            resume = resumable && !pausable
            verified = steps.filter { $0.state == "done" }.suffix(3).map { String($0.title.prefix(100)) }
        } else {
            canPause = false
            resume = false
            verified = []
        }
        func count(_ key: CodingKeys) -> Int? {
            guard let n = try? box?.decode(Int.self, forKey: key), (0...9_007_199_254_740_991).contains(n) else { return nil }
            return n
        }
        liveCursor = (try? box?.decode(Bool.self, forKey: .live)) == true ? count(.serial) : nil
        stepCount = count(.stepCount)
        elapsedMs = count(.elapsedMs)
        if let checks = try? box?.nestedContainer(keyedBy: CheckKey.self, forKey: .checks),
           let total = try? checks.decode(Int.self, forKey: .total), (1...9_007_199_254_740_991).contains(total),
           let verified = try? checks.decode(Int.self, forKey: .verified), (0...total).contains(verified) {
            checkLabel = "\(verified.formatted()) of \(total.formatted()) " + (total == 1 ? "check verified" : "checks verified")
        } else { checkLabel = nil }
        if let iso = try? box?.decode(String.self, forKey: .startedAt) {
            startedAt = (try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ??
                (try? Date(iso, strategy: Date.ISO8601FormatStyle()))
        } else { startedAt = nil }
    }

    var roundLabel: String {
        rounds.formatted() + (rounds == 1 ? " planning round" : " planning rounds")
    }

    // A step can generate several events. Only the coordinator knows the total.
    func workLabel(active: Bool) -> String? {
        var parts: [String] = []
        if let n = stepCount { parts.append(n.formatted() + (n == 1 ? " tool step attempted" : " tool steps attempted")) }
        if let checkLabel { parts.append(checkLabel) }
        if !active, let ms = elapsedMs { parts.append(RunUsage.duration(ms) + " elapsed") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

struct RunUsage: Decodable, Equatable {
    enum Counter: String, CodingKey {
        case calls, failed, external, ms, input, output, measured, missingUsage
        case cached, cacheWrite, unavailable, unpriced
    }
    private enum Price: CodingKey { case cost }
    private let counts: [Counter: Int]
    let cost: Double?
    subscript(_ key: Counter) -> Int { counts[key] ?? 0 }

    init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: Counter.self)
        var values = [Counter: Int]()
        for key in box.allKeys {
            if let n = try? box.decode(Int.self, forKey: key), (0...9_007_199_254_740_991).contains(n) {
                values[key] = n
            }
        }
        guard values[.calls] != nil else { throw LumaError("Missing model call count.") }
        counts = values
        let price = try decoder.container(keyedBy: Price.self)
        if let amount = try? price.decode(Double.self, forKey: .cost), amount.isFinite, amount >= 0 {
            cost = amount
        } else {
            cost = nil
        }
    }

    var estimated: Int { max(0, self[.calls] + self[.unavailable] - self[.measured] - self[.missingUsage]) }
    var tokensUnknown: Bool { self[.missingUsage] > 0 && self[.input] + self[.output] == 0 }
    var tokenLabel: String {
        if tokensUnknown { return "Tokens unknown" }
        let total = self[.input] + self[.output]
        return (estimated > 0 ? "≈ " : "") + total.formatted() + (total == 1 ? " token" : " tokens") +
            (self[.missingUsage] > 0 ? " + unknown" : "")
    }
    var priced: Bool { cost != nil && (self[.unpriced] == 0 || (cost ?? 0) > 0) }
    var costLabel: String {
        guard let cost, priced else { return "Cost unknown" }
        let amount = cost > 0 && cost < 1e-6 ? "Under $0.000001" :
            (self[.external] > 0 ? "Est. " : "") + cost.formatted(.currency(code: "USD").precision(.fractionLength(2...6)))
        return amount + (self[.unpriced] > 0 ? " + unknown" : "")
    }
    var exactCostLabel: String {
        guard let cost, priced else { return "Unknown" }
        return cost > 0 && cost < 1e-12 ? "Under $0.000000000001" :
            cost.formatted(.currency(code: "USD").precision(.fractionLength(2...12)))
    }
    var modelTime: String { Self.duration(self[.ms]) }
    static func duration(_ ms: Int) -> String {
        if ms < 1000 { return ms.formatted() + " ms" }
        if ms < 60_000 {
            return (Double(ms) / 1000).formatted(.number.precision(.fractionLength(1))) + " s"
        }
        if ms < 3_600_000 { return "\(ms / 60_000) min \((ms % 60_000) / 1000) s" }
        return "\(ms / 3_600_000) h \((ms / 60_000) % 60) min"
    }
    var sourceLabel: String {
        let measured = self[.measured], missing = self[.missingUsage]
        return [measured > 0 ? measured.formatted() + " reported" : nil,
                estimated > 0 ? estimated.formatted() + " estimated" : nil,
                missing > 0 ? missing.formatted() + " missing" : nil]
            .compactMap { $0 }.joined(separator: " · ")
    }
    func recordedCost(for turn: ChatSession) -> String {
        if self[.calls] == 0 && (cost ?? 0) == 0 {
            if turn.interrupted || self[.unavailable] > 0 || self[.unpriced] > 0 { return "Unknown" }
            if turn.active { return "Pending" }
        }
        return exactCostLabel
    }
    func summary(for turn: ChatSession) -> String {
        if self[.calls] == 0 {
            if turn.interrupted || self[.unavailable] > 0 || self[.failed] > 0 { return "No completed calls recorded" }
            return turn.active ? "No completed calls yet" : "No model calls"
        }
        return tokenLabel + " · " + costLabel + " · " + modelTime + " model time"
    }
}

struct ChatSession: Decodable, Identifiable, Equatable {
    let chatId, turnId: UUID
    let state, target, detail, updatedAt: String
    let jobId, goalId: String?
    let requestedTarget, offerId: String?
    var agent: AgentRun?
    // Live counters stay in the state feed. Updating them never requests a
    // second copy of the reply or invalidates a response in flight.
    var replyIdentity: Self {
        var key = self
        key.agent = nil
        return key
    }
    var id: UUID { chatId }
    var planning: Bool { state == "running" || state == "queued" }
    var active: Bool { planning || state == "waiting" }
    var interrupted: Bool { state == "stopped" || state == "failed" }
    var paused: Bool { state == "stopped" && agent?.paused == true }
    var resumable: Bool {
        agent?.resume == true && (paused || state == "failed" || state == "complete") &&
        jobId == nil && goalId == nil && offerId == nil
    }
    var title: String {
        switch state {
        case "running": "Working"
        case "queued": "Queued"
        case "waiting": "In progress"
        case "review": "Ready to review"
        case "failed": "Needs attention"
        case "stopped": paused ? "Paused" : "Stopped"
        default: "Finished"
        }
    }
}

struct ChatStatus: Decodable {
    let session: ChatSession
    let result: Reply?
    // This is available only on an exact status read. Never put the goal
    // into the composer, the state feed, or the outgoing continuation.
    let originalGoal: String?
    private enum Key: CodingKey { case session, result, agent, goal }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Key.self)
        session = try fields.decode(ChatSession.self, forKey: .session)
        result = try fields.decodeIfPresent(Reply.self, forKey: .result)
        if session.resumable {
            let run = try fields.nestedContainer(keyedBy: Key.self, forKey: .session)
                .nestedContainer(keyedBy: Key.self, forKey: .agent)
            originalGoal = try run.decodeIfPresent(String.self, forKey: .goal)
        } else { originalGoal = nil }
    }
}

struct AgentCheckpoint: Identifiable, Equatable {
    let sender: String
    let turn: ChatSession
    let machine, previous: Device
    let provider: AgentService
    var id: UUID { turn.turnId }
    static let stale = LumaError("This chat, its provider or machine changed. Review the latest status before continuing.")

    func matches(_ status: ChatStatus) -> Bool {
        // New coordinators withhold the original task if a newer turn
        // supersedes this one. Older versions provided neither field.
        if let goal = status.originalGoal {
            guard goal.utf16.count <= 2000, !goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        } else if provider.runRevision != nil { return false }
        return status.session.replyIdentity == turn && status.session.resumable &&
        status.result?.job == nil && status.result?.goal == nil && status.result?.offerId == nil &&
        status.result?.reply?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }
}

struct RunEvent: Decodable, Equatable {
    let seq: Int
    let kind, state, text: String
    let target: String?
}

// Keep only the two latest public labels in memory. The status endpoint is
// still authoritative for the final reply, receipts and other actions.
struct RunPacket: Decodable {
    let session: ChatSession
    let cursor: Int
    let ended: Bool
    let events: [RunEvent]

    func valid(for turn: ChatSession, after: Int) -> Bool {
        let states = ["running", "queued", "waiting", "review", "complete", "failed", "stopped"]
        guard turn.planning, let floor = turn.agent?.liveCursor, after >= 0,
              session.chatId == turn.chatId, session.turnId == turn.turnId,
              session.agent?.liveCursor == cursor, cursor >= max(floor, after),
              states.contains(session.state), ended == !session.planning, events.count <= 32,
              events.isEmpty ? cursor == after : cursor - events.count >= after else { return false }
        return events.enumerated().allSatisfy { index, event in
            event.seq == cursor - events.count + index + 1 &&
            ["progress", "tool", "job", "terminal"].contains(event.kind) && states.contains(event.state) &&
            !event.text.isEmpty && event.text.utf16.count <= 220 && !event.text.contains(/\p{C}/)
        }
    }
}

struct AgentService: Decodable, Equatable {
    let enabled: Bool
    let external: Bool?
    let name: String?
    var startInAgent: Bool?
    var runRevision: String?

    static func requested(_ text: String) -> Bool {
        text.drop(while: \.isWhitespace).prefix(6).lowercased() == "agent:"
    }

    var provider: String {
        let family = name?.components(separatedBy: " · ").first ?? ""
        switch family {
        case "Apple Intelligence", "Ollama", "Ollama endpoint", "OpenAI", "Claude", "Gemini", "Grok",
             "Claude Code", "Codex CLI", "Gemini CLI", "Codex agent", "Claude Code agent", "Gemini agent": return family
        default: return external == false ? "On coordinator" : "External AI"
        }
    }
}

// A change to the coordinator default must never redirect an open draft.
// Only remember choices for this pairing and its remaining conversations.
struct ChatMode {
    private(set) var selected = false
    private var choices: [UUID: Bool] = [:]

    mutating func enter(_ id: UUID, in state: Snapshot, fresh: Bool, carryingDraft: Bool) {
        let chats = state.chatSessions ?? []
        let retained = Set(chats.map(\.chatId))
        choices = choices.filter { retained.contains($0.key) || $0.key == id }
        if carryingDraft { return }
        if let choice = choices[id] { selected = choice }
        else if let turn = chats.first(where: { $0.chatId == id }) { selected = turn.agent != nil }
        else { selected = fresh && state.ownerAgent?.startInAgent == true }
    }

    mutating func choose(_ agent: Bool, for id: UUID) {
        selected = agent
        choices[id] = agent
    }

    func usesAgent(_ text: String, replacing turn: ChatSession? = nil) -> Bool {
        AgentService.requested(text) || (turn.map { $0.agent != nil } ?? selected)
    }

    func request(_ input: String, in state: Snapshot, replacing turn: ChatSession? = nil) throws -> (text: String, agent: Bool) {
        let agent = usesAgent(input, replacing: turn)
        guard !agent || state.ownerAgent != nil else {
            throw LumaError("Agent is unavailable for this account. Check settings on the coordinator.")
        }
        guard input.utf16.count <= 2000 else { throw LumaError("Shorten your instructions to 2,000 characters.") }
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if AgentService.requested(text) { text = text.dropFirst(6).trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !text.isEmpty else { throw LumaError("Add instructions for Luma.") }
        return (text, agent)
    }
}

struct PhoneScreenRequest: Decodable, Equatable {
    let id: String
    let expiresAt: Int64?
    let viewer, state: String

    func pending(at date: Date = .now) -> Bool {
        guard state == "requested", UUID(uuidString: id) != nil,
              !viewer.isEmpty, viewer.utf16.count <= 120, !viewer.contains(/[\p{C}\p{Zl}\p{Zp}]/),
              let expiresAt else { return false }
        let now = Int64(date.timeIntervalSince1970 * 1000)
        return expiresAt > now && expiresAt <= now + 181_000
    }
}

struct Snapshot: Decodable {
    // An absent list means the coordinator only supports synchronous requests.
    var chatSessions: [ChatSession]?
    var intelligence: AIService?
    var agent: AgentService?
    var pool: MachinePool?
    let phoneScreen: PhoneScreenRequest?
    let me: String
    let devices: [Device]
    var jobs: [Job]
    var clipSync: Bool?
    var clipSyncV1, clipFilesV1: Bool?
    var clipRetentionDays: Int?
    var clips: [Clip]?
    var goals: [Goal]?
    let schedules: [Schedule]?
    let metrics: UsageReport?
    let canThink: Bool?
    let account: Account?
    let accounts: [Account]?
    var shares: [DeviceShare]?

    var ownerAgent: AgentService? {
        guard account?.id == "owner", account?.role == "owner", agent?.enabled == true else { return nil }
        return agent
    }

    private func latestOwnerTurn(_ turn: ChatSession, sender: String) -> Bool {
        me == sender && ownerAgent != nil &&
        devices.contains { $0.id == sender && $0.accountId == "owner" && $0.shared == false } &&
        chatSessions?.first(where: { $0.chatId == turn.chatId }) == turn
    }

    func canPause(_ turn: ChatSession, sender: String) -> Bool {
        latestOwnerTurn(turn, sender: sender) && turn.planning && turn.agent?.canPause == true &&
        turn.jobId == nil && turn.goalId == nil && turn.offerId == nil &&
        devices.contains { $0.id == turn.target } && devices.contains { $0.id == (turn.requestedTarget ?? turn.target) }
    }

    func checkpoint(_ turn: ChatSession, sender: String) -> AgentCheckpoint? {
        guard turn.resumable, latestOwnerTurn(turn, sender: sender), let provider = ownerAgent,
              let machine = devices.first(where: { $0.id == (turn.requestedTarget ?? turn.target) && $0.online }),
              let previous = devices.first(where: { $0.id == turn.target && $0.online }) else { return nil }
        if let revision = provider.runRevision, revision.isEmpty || revision.utf16.count > 256 { return nil }
        return AgentCheckpoint(sender: sender, turn: turn.replyIdentity, machine: machine, previous: previous, provider: provider)
    }

    func allowsProgress(_ turn: ChatSession, sender: String) -> Bool {
        guard me == sender, account?.id == "owner", account?.role == "owner", agent?.enabled == true,
              turn.planning, turn.agent?.liveCursor != nil,
              devices.contains(where: { $0.id == me && $0.accountId == account?.id && $0.shared == false }),
              devices.contains(where: { $0.id == turn.target }) else { return false }
        return chatSessions?.first(where: { $0.chatId == turn.chatId })?.turnId == turn.turnId
    }

    // A slower state request may have left before a newer progress packet.
    // A terminal state (including a restart with cursor zero) always wins.
    mutating func preserveProgress(_ turn: ChatSession?) {
        guard let turn, let serial = turn.agent?.liveCursor,
              let index = chatSessions?.firstIndex(where: { $0.chatId == turn.chatId }),
              let incoming = chatSessions?[index], incoming.turnId == turn.turnId,
              allowsProgress(incoming, sender: me), let previous = incoming.agent?.liveCursor,
              devices.contains(where: { $0.id == turn.target }),
              serial > previous || (!turn.planning && serial == previous) else { return }
        chatSessions?[index] = turn
    }

    func allowsApproval(_ offer: PlacementOffer) -> Bool {
        guard offer.autoRun == true, let alternative = offer.alternative, alternative != offer.original,
              let account else { return false }
        return devices.contains { $0.id == alternative && $0.online && $0.shared != true && $0.accountId == account.id }
    }

    var canShareTaskPreviews: Bool {
        account?.id == "owner" && account?.role == "owner" &&
        devices.contains { $0.id == me && $0.platform == "ios" && $0.accountId == "owner" && $0.shared == false }
    }

    func permitsTaskPreview(_ claim: Job) -> Bool {
        guard canShareTaskPreviews, claim.previewAllowed == true, claim.status == "running",
              claim.target == me, !claim.from.isEmpty, claim.from != me, claim.capacityRun != true,
              claim.fromAccountId == nil || claim.fromAccountId == "owner" else { return false }
        if let sender = devices.first(where: { $0.id == claim.from }) {
            return sender.accountId == "owner" && sender.shared == false
        }
        // A web sender can be absent from the picker. The coordinator checks its
        // account and chat before it grants a preview on this specific claim.
        return true
    }

    func permitsPhoneAI(_ job: Job) -> Bool {
        guard job.action == "ask_ai", job.target == me, account?.id == "owner", account?.role == "owner",
              job.fromAccountId == "owner", job.accountRun == true, job.capacityRun != true,
              job.approvalCurrent, !job.from.isEmpty,
              devices.contains(where: { $0.id == me && $0.accountId == "owner" && $0.shared == false &&
                                          $0.capabilities.contains("ask_ai") }) else { return false }
        if let sender = devices.first(where: { $0.id == job.from }) {
            return sender.accountId == "owner" && sender.shared == false
        }
        // The authenticated web sender is absent from the native picker.
        return true
    }

    func permitsAutoRun(_ job: Job, enabled: Bool) -> Bool {
        if job.action == "ask_ai", !permitsPhoneAI(job) { return false }
        let supported = job.accountRun == true && job.capacityRun != true ? Command.capabilities.contains(job.action)
            : enabled && ["note", "timer"].contains(job.action)
        guard supported, job.status == "pending", job.target == me, job.approvalCurrent, !job.from.isEmpty,
              let account, !account.id.isEmpty, job.value.utf16.count <= 1800,
              devices.contains(where: { $0.id == me && $0.shared != true && $0.accountId == account.id && $0.capabilities.contains(job.action) }),
              (try? Command(action: job.action, value: job.value)) != nil else { return false }
        guard job.fromAccountId == account.id else { return false }
        if let sender = devices.first(where: { $0.id == job.from }) {
            return sender.shared != true && sender.accountId == account.id
        }
        // Browser senders are absent from the native device picker.
        return true
    }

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
        case me = "self", phoneScreen, devices, jobs, chatSessions, clipSync, clipSyncV1, clipFilesV1, clipRetentionDays, clips, goals, canThink, account, accounts, shares, schedules, metrics, pool, intelligence, agent
    }
}

struct Reply: Decodable {
    let offerId: String?
    let reply: String?
    let job: Job?
    let goal: Goal?
    let session: ChatSession?
}

enum Command {
    static let shareable = ["note", "timer", "open_url", "maps", "clipboard", "reminder"]
    static let capabilities = shareable + ["ask_ai"]
    case note(String), timer(Int), open(URL), maps(URL), clipboard(String), reminder(String), askAI(String)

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
        case "ask_ai":
            guard value.utf16.count <= 1800, !value.contains(/[\p{Cc}\p{Zl}\p{Zp}]/) else { throw invalid }
            self = .askAI(value)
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
        case .askAI: "Ask Apple Intelligence on this iPhone"
        }
    }
}
