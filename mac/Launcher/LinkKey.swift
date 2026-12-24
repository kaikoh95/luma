import Foundation
import LocalAuthentication
import Security

// The key that seals a paired machine's link credential. The app alone calls this:
// a helper would answer every program that asks it.
enum LinkKey {
    /// The service of the key that wraps the host's secrets. Its item has a label of its own.
    static let host = "io.kaikoh.luma.host"

    static func read(profile: URL, service: String = "io.kaikoh.luma.link", keychain: SecKeychain? = nil) -> Data? {
        // A build without a team loses its item with each rebuild. This stands before
        // every call to a keychain that the caller did not pass.
        if keychain == nil && !signedByTeam() { return nil }
        // A file keychain, as the login keychain is, does not heed LAContext.
        var prompts = DarwinBoolean(true)
        SecKeychainGetUserInteractionAllowed(&prompts)
        SecKeychainSetUserInteractionAllowed(false)
        defer { SecKeychainSetUserInteractionAllowed(prompts.boolValue) }
        let context = LAContext()
        context.interactionNotAllowed = true
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: profile.standardizedFileURL.path,
            kSecAttrSynchronizable as String: false
        ]
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecUseAuthenticationContext as String] = context
        if let keychain { query[kSecMatchSearchList as String] = [keychain] }
        var value: CFTypeRef?
        let found = SecItemCopyMatching(query as CFDictionary, &value)
        if found == errSecSuccess, let key = value as? Data, key.count == 32 { return key }
        // Only a missing item is made. A refusal leaves what is there.
        guard found == errSecItemNotFound else { return nil }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        var new = item
        new[kSecValueData as String] = Data(bytes)
        new[kSecAttrLabel as String] = service == host ? "Luma data on this Mac" : "Luma machine link"
        new[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        new[kSecUseAuthenticationContext as String] = context
        if let keychain { new[kSecUseKeychain as String] = keychain }
        return SecItemAdd(new as CFDictionary, nil) == errSecSuccess ? Data(bytes) : nil
    }

    private static func signedByTeam() -> Bool {
        var code: SecCode?
        var file: SecStaticCode?
        var information: CFDictionary?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
              SecCodeCopyStaticCode(code, [], &file) == errSecSuccess, let file,
              SecCodeCopySigningInformation(file, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess
        else { return false }
        return (information as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] is String
    }
}
