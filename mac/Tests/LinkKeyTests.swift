import Foundation
import Security

// Every call passes a keychain file of this test, except the one that must end at the
// team check. Prompts are off for the whole process, so no failure can put one on screen.
@main struct LinkKeyTests {
    static let password = "synthetic"

    static func main() throws {
        SecKeychainSetUserInteractionAllowed(false)
        let arguments = Array(CommandLine.arguments.dropFirst())
        if arguments.count == 2 { return second(keychain: arguments[0], profile: arguments[1]) }

        let files = FileManager.default
        let folder = files.temporaryDirectory.appendingPathComponent("LinkKeyTests-" + UUID().uuidString)
        let profile = folder.appendingPathComponent("profile")
        try files.createDirectory(at: profile, withIntermediateDirectories: true)
        let path = folder.appendingPathComponent("test.keychain").path
        var created: SecKeychain?
        let status = SecKeychainCreate(path, UInt32(password.utf8.count), password, false, nil, &created)
        var failed: [String] = []
        if status == errSecSuccess, let keychain = created {
            let first = LinkKey.read(profile: profile, keychain: keychain)
            if first?.count != 32 { failed.append("32 bytes") }
            if LinkKey.read(profile: profile, keychain: keychain) != first { failed.append("the same key twice") }
            let other = LinkKey.read(profile: folder.appendingPathComponent("other"), keychain: keychain)
            if other?.count != 32 || other == first { failed.append("one key for each profile") }
            if try secondProgram(in: folder, keychain: path, profile: profile.path) != "nil" {
                failed.append("a second program is refused")
            }
            if LinkKey.read(profile: profile, keychain: keychain) != first { failed.append("the key stays") }
            if LinkKey.read(profile: profile) != nil { failed.append("a program without a team gets nil") }
            let host = LinkKey.read(profile: profile, service: "io.kaikoh.luma.host", keychain: keychain)
            if host?.count != 32 || host == first || LinkKey.read(profile: profile, service: "io.kaikoh.luma.host") != nil {
                failed.append("the lines of mac/test.sh:59 for LinkKey alone, with the keychain that the test makes and removes: two services give two keys, and an unsigned build gives none")
            }
            SecKeychainDelete(keychain)
        } else {
            failed.append("keychain file, status \(status)")
        }
        try files.removeItem(at: folder)
        guard failed.isEmpty else {
            print("LinkKeyTests.swift: a keychain file in a temporary folder gives the same key twice, a second program is refused with prompts off, a program without a team gets nil")
            print("Failed: " + failed.joined(separator: ", "))
            exit(1)
        }
        print("LinkKey tests passed")
    }

    // The same code under another identifier is another program to the keychain.
    static func secondProgram(in folder: URL, keychain: String, profile: String) throws -> String {
        let copy = folder.appendingPathComponent("second-program")
        try FileManager.default.copyItem(atPath: Bundle.main.executablePath!, toPath: copy.path)
        _ = try run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", "io.kaikoh.luma.tests.second", copy.path])
        return try run(copy.path, [keychain, profile])
    }

    static func second(keychain path: String, profile: String) {
        var keychain: SecKeychain?
        guard SecKeychainOpen(path, &keychain) == errSecSuccess, let keychain,
              SecKeychainUnlock(keychain, UInt32(password.utf8.count), password, true) == errSecSuccess
        else { return print("no keychain") }
        print(LinkKey.read(profile: URL(fileURLWithPath: profile), keychain: keychain) == nil ? "nil" : "key")
    }

    static func run(_ program: String, _ arguments: [String]) throws -> String {
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: program)
        process.arguments = arguments
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        let deadline = DispatchWorkItem { process.terminate() }
        DispatchQueue.global().asyncAfter(deadline: .now() + 60, execute: deadline)
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        deadline.cancel()
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
