// Only the wrapping key for this installation's provider connections.
// No API credentials, command-line arguments, URLs or user prompts.
import Foundation
import Security

@main struct ProviderKey {
    struct Request: Decodable { let id: UUID; let create: Bool }
    static func main() {
        guard let input = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile()) else { exit(1) }
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "local.luma.mac.provider-key.v1",
            kSecAttrAccount as String: input.id.uuidString,
            kSecAttrSynchronizable as String: false
        ]
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let result = SecItemCopyMatching(query as CFDictionary, &value)
        var key: Data
        if result == errSecSuccess, let bytes = value as? Data, bytes.count == 32 {
            key = bytes
        } else if result == errSecItemNotFound && input.create {
            var raw = [UInt8](repeating: 0, count: 32)
            guard SecRandomCopyBytes(kSecRandomDefault, 32, &raw) == errSecSuccess else { exit(1) }
            key = Data(raw)
            var new = item
            new[kSecValueData as String] = key
            new[kSecAttrLabel as String] = "Luma AI connections"
            new[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            guard SecItemAdd(new as CFDictionary, nil) == errSecSuccess else { exit(1) }
        } else {
            exit(1)
        }
        guard let output = try? JSONEncoder().encode(["key": key.base64EncodedString()]) else { exit(1) }
        FileHandle.standardOutput.write(output)
    }
}
