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
enum UnlockHelper {
    struct Sealed: Decodable { let attempt, device, key, iv, box: String }
    struct Reply: Encodable, Equatable {
        let ok: Bool
        var unlocked: Bool?
        var code: String?
        var verified: Bool?
        static func refused(_ code: String) -> Reply { Reply(ok: false, code: code) }
    }
    typealias Keys = [Unicode.Scalar: (code: CGKeyCode, flags: CGEventFlags)]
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
        // Whether this user's session is the one on the screen. A Mac that does not say is not typed on.
        var console: () -> Bool = { false }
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

    // Whether the layout has a key for every character. A dead key writes none by itself.
    static func typeable(_ password: [UInt8], with keys: Keys) -> Bool {
        String(decoding: password, as: UTF8.self).unicodeScalars.allSatisfy { keys[$0] != nil }
    }

    // True where all of it went to the locked screen of this user. Before every character it asks again, and stops
    // at once where either is no longer so: the rest would land in the app in front, or with another person.
    static func type(_ password: [UInt8], on mac: Mac) -> Bool {
        let keys = mac.layout()
        guard typeable(password, with: keys) else { return false }
        func ready() -> Bool { mac.console() && mac.locked() }
        func press(_ code: CGKeyCode, _ flags: CGEventFlags = [], _ words: [UniChar]? = nil) {
            mac.key(code, true, flags, words)
            mac.pause(8)
            mac.key(code, false, flags, words)
            mac.pause(8)
        }
        // The field is there only once a key has brought it up. Backspace does, and writes nothing.
        guard ready() else { return false }
        press(CGKeyCode(kVK_Delete))
        mac.pause(400)
        var bytes = password.makeIterator()
        var parser = Unicode.UTF8.ForwardParser()
        while case .valid(let encoded) = parser.parseScalar(from: &bytes) {
            let scalar = Unicode.UTF8.decode(encoded)
            guard let found = keys[scalar], ready(),
                  stroke(found, words: Array(String(scalar).utf16), key: mac.key, pause: { mac.pause(8) }, ready: ready)
            else { return false }
        }
        mac.pause(60)
        guard ready() else { return false }
        press(CGKeyCode(kVK_Return))
        return true
    }

    // One character on its own key, with Shift and Option held around it as a hand holds them. False where `ready`
    // said no after they went down: they are let go either way. Also the typing of the owner's own viewer in front
    // of a prompt of the Mac (Assist.swift).
    static func stroke(_ found: (code: CGKeyCode, flags: CGEventFlags), words: [UniChar],
                       key: (CGKeyCode, Bool, CGEventFlags, [UniChar]?) -> Void, pause: () -> Void,
                       ready: () -> Bool = { true }) -> Bool {
        let held = [(CGEventFlags.maskShift, kVK_Shift), (.maskAlternate, kVK_Option)]
            .filter { found.flags.contains($0.0) }
        var down: CGEventFlags = []
        for (flag, code) in held {
            down.insert(flag)
            key(CGKeyCode(code), true, down, nil)
            pause()
        }
        let still = ready()
        if still {
            key(found.code, true, found.flags, words)
            pause()
            key(found.code, false, found.flags, words)
            pause()
        }
        for (flag, code) in held.reversed() {
            down.remove(flag)
            key(CGKeyCode(code), false, down, nil)
            pause()
        }
        return still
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
            guard mac.console() else { return .refused("console") }
            // Checked before anything is typed: a wrong password reaches no screen and gives no grant.
            guard mac.check(password) else { return Reply(ok: true, verified: false) }
            // The check takes a moment: another person may have the screen by now.
            guard mac.console() else { return .refused("console") }
            if !mac.locked() || !mac.mayType() { return Reply(ok: true, unlocked: !mac.locked(), verified: true) }
        }
        // Refused before the first key. A right password that cannot be typed still gives its grant.
        if !typeable(password, with: mac.layout()) {
            return grant ? Reply(ok: true, unlocked: false, code: "layout", verified: true) : .refused("layout")
        }
        mac.wake()
        let typed = type(password, on: mac)
        wipe(&password)
        // macOS says nothing of a wrong password: the screen stays locked.
        for _ in 0..<50 where typed && mac.locked() { mac.pause(100) }
        return Reply(ok: true, unlocked: mac.console() && !mac.locked(), verified: grant ? true : nil)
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
            mayType: { AXIsProcessTrusted() && CGPreflightPostEventAccess() },
            console: { ShareDisplay.onConsole })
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
    static func layout() -> Keys {
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return [:] }
        let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
        var found = Keys()
        data.withUnsafeBytes { bytes in
            guard let keyboard = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return }
            // The keys of the number pad are left out. The plain key wins, then Shift, Option and both.
            let states: [(Int, CGEventFlags)] = [(shiftKey | optionKey, [.maskShift, .maskAlternate]),
                                                 (optionKey, .maskAlternate), (shiftKey, .maskShift), (0, [])]
            for (modifiers, flags) in states {
                for code in (0..<128).reversed() where !(65...92).contains(code) {
                    var dead: UInt32 = 0, length = 0
                    var written = [UniChar](repeating: 0, count: 4)
                    // A dead key gives no character here, and so counts as missing.
                    let status = UCKeyTranslate(keyboard, UInt16(code), UInt16(kUCKeyActionDown),
                                                UInt32(modifiers >> 8), UInt32(LMGetKbdType()), 0, &dead,
                                                written.count, &length, &written)
                    guard status == noErr, dead == 0, length == 1, written[0] >= 32, written[0] != 127,
                          let scalar = Unicode.Scalar(written[0]) else { continue }
                    found[scalar] = (CGKeyCode(code), flags)
                }
            }
        }
        return found
    }
}
