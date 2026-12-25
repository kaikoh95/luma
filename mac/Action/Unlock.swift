import Carbon.HIToolbox
import CoreGraphics
import CryptoKit
import Foundation
import IOKit.pwr_mgt
import OpenDirectory

// `luma-action --unlock` types the owner's password on the locked screen of this Mac, for their own paired browser
// (hub/screen-unlock.js). The password comes sealed for a key that is made here for one attempt. It stands in no
// argument, file or log, and no answer says anything of it.
// `--grant` asks for the same password as the proof for full control: Open Directory says yes or no, and only a
// right one is typed where the screen is locked.
// The order of the typing and the look into the keyboard layout follow Pact (mac/Sources/Hand/Lock.swift,
// Apache License 2.0).
enum UnlockHelper {
    struct Sealed: Decodable { let attempt, device, key, iv, box: String }
    struct Reply: Encodable, Equatable {
        let ok: Bool
        var unlocked: Bool?
        var code: String?
        var verified: Bool?
        static func refused(_ code: String) -> Reply { Reply(ok: false, code: code) }
    }
    typealias Keys = [Unicode.Scalar: (code: CGKeyCode, shift: Bool)]
    // What the Mac is asked and told, so that a test types against a made-up lock and keyboard.
    struct Mac {
        var locked: () -> Bool
        var wake: () -> Void
        var layout: () -> Keys
        var key: (_ code: CGKeyCode, _ down: Bool, _ flags: CGEventFlags, _ words: [UniChar]?) -> Void
        var pause: (_ milliseconds: Int) -> Void
        // Whether this is the password of the person who is logged in. A Mac that does not say takes none.
        var check: (_ password: [UInt8]) -> Bool = { _ in false }
        var mayType: () -> Bool = { true }
    }

    static func refusal(console: Bool, locked: Bool, allowed: Bool) -> String? {
        if !console { return "console" }
        if !locked { return "not_locked" }
        return allowed ? nil : "permission"
    }

    // The same words as web/screen-unlock.js: a box fits one attempt, one device and one pair of keys.
    static func open(_ sealed: Sealed, with own: P256.KeyAgreement.PrivateKey) throws -> [UInt8] {
        guard let peer = Data(base64Encoded: sealed.key), let iv = Data(base64Encoded: sealed.iv),
              let box = Data(base64Encoded: sealed.box), box.count > 16 else { throw CryptoKitError.incorrectParameterSize }
        let shared = try own.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: peer))
        let info = ["luma.unlock.v1", sealed.attempt, sealed.device,
                    own.publicKey.x963Representation.base64EncodedString(), sealed.key].joined(separator: "\n")
        let key = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: Data(info.utf8),
                                                 outputByteCount: 32)
        var plain = try AES.GCM.open(AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: iv), ciphertext: box.dropLast(16),
                                                       tag: box.suffix(16)), using: key)
        defer { plain.resetBytes(in: plain.startIndex..<plain.endIndex) }
        return [UInt8](plain)
    }

    static func wipe(_ bytes: inout [UInt8]) {
        bytes.withUnsafeMutableBytes { buffer in
            if let base = buffer.baseAddress { _ = memset_s(base, buffer.count, 0, buffer.count) }
        }
    }

    // True where all of it went to a locked screen. Before every character it asks whether the screen is still
    // locked, and stops at once where it is not: the rest would land in the app in front.
    static func type(_ password: [UInt8], on mac: Mac) -> Bool {
        let keys = mac.layout()
        func press(_ code: CGKeyCode, _ flags: CGEventFlags = [], _ words: [UniChar]? = nil) {
            mac.key(code, true, flags, words)
            mac.pause(8)
            mac.key(code, false, flags, words)
            mac.pause(8)
        }
        // The field is there only once a key has brought it up. Backspace does, and writes nothing.
        guard mac.locked() else { return false }
        press(CGKeyCode(kVK_Delete))
        mac.pause(400)
        var bytes = password.makeIterator()
        var parser = Unicode.UTF8.ForwardParser()
        while case .valid(let encoded) = parser.parseScalar(from: &bytes) {
            let scalar = Unicode.UTF8.decode(encoded)
            let found = keys[scalar]
            let shifted = found?.shift == true
            guard mac.locked() else { return false }
            if shifted {
                mac.key(CGKeyCode(kVK_Shift), true, .maskShift, nil)
                mac.pause(8)
            }
            // Asked again after the wait for Shift, which is let go either way.
            let still = mac.locked()
            if still { press(found?.code ?? 0, shifted ? .maskShift : [], Array(String(scalar).utf16)) }
            if shifted {
                mac.key(CGKeyCode(kVK_Shift), false, [], nil)
                mac.pause(8)
            }
            guard still else { return false }
        }
        mac.pause(60)
        guard mac.locked() else { return false }
        press(CGKeyCode(kVK_Return))
        return true
    }

    static func answer(_ sealed: Sealed, own: P256.KeyAgreement.PrivateKey, on mac: Mac,
                       grant: Bool = false) -> Reply {
        guard grant || mac.locked() else { return .refused("not_locked") }
        guard var password = try? open(sealed, with: own) else { return .refused("sealed") }
        defer { wipe(&password) }
        // A control character would press a key of its own.
        let broken = transcode(password.makeIterator(), from: UTF8.self, to: UTF32.self, stoppingOnError: true) { _ in }
        guard !password.isEmpty, password.count <= 1024, !broken,
              !password.contains(where: { $0 < 32 || $0 == 127 }) else { return .refused("input") }
        if grant {
            // Checked before anything is typed: a wrong password reaches no screen and gives no grant.
            guard mac.check(password) else { return Reply(ok: true, verified: false) }
            if !mac.locked() || !mac.mayType() { return Reply(ok: true, unlocked: !mac.locked(), verified: true) }
        }
        mac.wake()
        let typed = type(password, on: mac)
        wipe(&password)
        // macOS says nothing of a wrong password: the screen stays locked.
        for _ in 0..<50 where typed && mac.locked() { mac.pause(100) }
        return Reply(ok: true, unlocked: !mac.locked(), verified: grant ? true : nil)
    }

    @MainActor static func serve(grant: Bool) {
        // The process is gone after 60 seconds, whatever it waits for.
        alarm(60)
        func say<Value: Encodable>(_ value: Value) {
            if let line = try? JSONEncoder().encode(value) {
                try? FileHandle.standardOutput.write(contentsOf: line + Data([10]))
            }
        }
        let mac = live()
        // A grant needs no lock and no permission to type: it may only check the password.
        if let code = grant ? (ShareDisplay.onConsole ? nil : "console")
            : refusal(console: ShareDisplay.onConsole, locked: mac.locked(), allowed: mac.mayType()) {
            return say(Reply.refused(code))
        }
        let own = P256.KeyAgreement.PrivateKey()
        say(["key": own.publicKey.x963Representation.base64EncodedString()])
        guard let line = readLine(), line.utf8.count <= 8192,
              let sealed = try? JSONDecoder().decode(Sealed.self, from: Data(line.utf8)) else { return }
        say(answer(sealed, own: own, on: mac, grant: grant))
    }

    @MainActor private static func live() -> Mac {
        let source = CGEventSource(stateID: .hidSystemState)
        return Mac(
            locked: { ShareDisplay.screenLocked },
            wake: {
                // As a key pressed at the Mac would: until then a dark screen shows no field.
                var assertion = IOPMAssertionID(0)
                IOPMAssertionDeclareUserActivity("Luma unlocks this Mac for its owner" as CFString,
                                                 kIOPMUserActiveLocal, &assertion)
                if CGDisplayIsAsleep(CGMainDisplayID()) != 0 { Thread.sleep(forTimeInterval: 1) }
            },
            layout: layout,
            key: { code, down, flags, words in
                let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
                event?.flags = flags
                if let words { event?.keyboardSetUnicodeString(stringLength: words.count, unicodeString: words) }
                event?.post(tap: .cghidEventTap)
            },
            pause: { Thread.sleep(forTimeInterval: Double($0) / 1000) },
            check: verify,
            mayType: { AXIsProcessTrusted() && CGPreflightPostEventAccess() })
    }

    private static func verify(_ password: [UInt8]) -> Bool {
        guard let text = String(bytes: password, encoding: .utf8),
              let node = try? ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeLocalNodes)),
              let user = try? node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil)
        else { return false }
        return (try? user.verifyPassword(text)) != nil
    }

    // Which key writes each character on the keyboard as it is set now, and whether with Shift. The locked screen
    // goes by the keys.
    private static func layout() -> Keys {
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return [:] }
        let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
        var found = Keys()
        data.withUnsafeBytes { bytes in
            guard let keyboard = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return }
            // The keys of the number pad are left out. The plain key wins over the one with Shift.
            for shift in [true, false] {
                for code in (0..<128).reversed() where !(65...92).contains(code) {
                    var dead: UInt32 = 0, length = 0
                    var written = [UniChar](repeating: 0, count: 4)
                    let status = UCKeyTranslate(keyboard, UInt16(code), UInt16(kUCKeyActionDown),
                                                shift ? UInt32(shiftKey >> 8) : 0, UInt32(LMGetKbdType()),
                                                OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, written.count,
                                                &length, &written)
                    guard status == noErr, length == 1, written[0] >= 32, let scalar = Unicode.Scalar(written[0])
                    else { continue }
                    found[scalar] = (CGKeyCode(code), shift)
                }
            }
        }
        return found
    }
}
