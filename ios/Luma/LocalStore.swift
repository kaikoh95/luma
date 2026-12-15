import Foundation
import Security

enum Vault {
    private static let item = [
        kSecClass as String: kSecClassGenericPassword as String,
        kSecAttrService as String: Bundle.main.bundleIdentifier ?? "local.luma.client",
        kSecAttrAccount as String: "activeHub"
    ]

    static func load() throws -> Connection? {
        var query: [String: Any] = item
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw LumaError("Couldn’t read your Keychain.") }
        let saved = try JSONDecoder().decode(Connection.self, from: data)
        guard saved.supportedOrigin else {
            throw LumaError("This saved pairing uses a different portal. Pair again with a new invitation.")
        }
        return saved
    }

    static func save(_ connection: Connection) throws {
        var query: [String: Any] = item
        let data = try JSONEncoder().encode(connection)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        var status = SecItemAdd(query as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(item as CFDictionary, [kSecValueData: data] as CFDictionary)
        }
        guard status == errSecSuccess else { throw LumaError("Couldn’t save this pairing to Keychain.") }
    }

    static func clear() throws {
        let status = SecItemDelete(item as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw LumaError("Couldn’t remove the pairing from Keychain. Remove this device from the coordinator.")
        }
    }
}

struct Note: Identifiable, Codable {
    var id = UUID()
    let text: String
    var timestamp = Date()
}

struct Receipt: Identifiable, Codable {
    let id: String
    let target: String
    let status: String
    let result: String
}

struct ChatSelection: Codable, Equatable {
    let sender: String
    let id: UUID
}

struct LocalStore: Codable {
    var chat: ChatSelection?
    var notes: [Note] = []
    var receipts: [Receipt] = []
    var attempted: [String: Int64]?
    private static func file() throws -> URL {
        try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                    appropriateFor: nil, create: true).appending(path: "local.json")
    }

    static func load() throws -> Self {
        let url = try file()
        guard FileManager.default.fileExists(atPath: url.path) else { return Self() }
        return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
    }

    mutating func commit(_ edit: (inout Self) -> Void) throws {
        var next = self
        edit(&next)
        try JSONEncoder().encode(next).write(to: Self.file(), options: [.atomic, .completeFileProtection])
        self = next
    }
}
