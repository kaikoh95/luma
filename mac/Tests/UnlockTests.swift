import CryptoKit
import Foundation

// A made-up lock state and keyboard only. Never call UnlockHelper.serve, and never post an event.
@main
enum UnlockTests {
    final class Screen {
        var locked = true
        var console = true
        var typed: [String] = []
        // The screen opens once this many keys have gone down.
        var opensAfter = Int.max
        var mac: UnlockHelper.Mac {
            UnlockHelper.Mac(locked: { self.locked }, wake: {},
                layout: { ["a": (0, []), "B": (11, .maskShift), "é": (14, .maskAlternate),
                           " ": (49, []), "S": (1, .maskShift), "m": (46, []), "p": (35, []), "l": (37, []),
                           "e": (14, []), "-": (27, []), "u": (32, []), "n": (45, []), "o": (31, []),
                           "c": (8, []), "k": (40, []), "1": (18, [])] },
                key: { code, down, _, words in
                    guard down, code != 56, code != 58 else { return }
                    self.typed.append(words.map { String(utf16CodeUnits: $0, count: $0.count) } ?? "#\(code)")
                    if self.typed.count >= self.opensAfter { self.locked = false }
                },
                pause: { _ in }, console: { self.console })
        }
    }

    static func main() throws {
        // The vector of tests/products/screen-unlock.test.js.
        let own = try P256.KeyAgreement.PrivateKey(rawRepresentation:
            Data(SHA256.hash(data: Data("luma unlock vector: mac".utf8))))
        precondition(own.publicKey.x963Representation.base64EncodedString() ==
            "BNRJGCfd3scQXHbPu0URFwUQfl4E0o2qmyKit6IN8vXOUMta6jSyTHozAI1NegKrG/BOygTzTTv/OOiqKpmGbCo=")
        let page = "BOSwUfAq2Mie47S3aD07FWBWGy60NsTwVQy2/oRy0fp1dV/7BE8xdaM+gFJ8hWnKKxTT/4tHK2b0P43gZhEKFIs="
        let sealed = UnlockHelper.Sealed(attempt: "attempt-1", device: "web-1",
            key: page,
            iv: "AAECAwQFBgcICQoL", box: "Ic9alO1EtJK/pabQkgSuW/+5vB98pO8UEUSU1a6PCP5J")
        let opened = try UnlockHelper.open(sealed, with: own)
        precondition(opened == Array("Sample-unlock 1é".utf8))
        let other = UnlockHelper.Sealed(attempt: "attempt-1", device: "web-2", key: sealed.key, iv: sealed.iv,
                                        box: sealed.box)
        precondition((try? UnlockHelper.open(other, with: own)) == nil)

        // Backspace, the characters, Return.
        let whole = Screen()
        precondition(UnlockHelper.type(Array("aBé".utf8), on: whole.mac))
        precondition(whole.typed == ["#51", "a", "B", "é", "#36"])
        // The screen opens under the typing: nothing more is typed, and no Return.
        let opening = Screen()
        opening.opensAfter = 2
        precondition(!UnlockHelper.type(Array("aBé".utf8), on: opening.mac))
        precondition(opening.typed == ["#51", "a"])
        let open = Screen()
        open.locked = false
        precondition(!UnlockHelper.type(Array("a".utf8), on: open.mac) && open.typed.isEmpty)
        precondition(UnlockHelper.answer(sealed, own: own, on: open.mac) == .refused("not_locked"))

        // A screen that stays locked says that the password was wrong.
        let wrong = Screen()
        precondition(UnlockHelper.answer(sealed, own: own, on: wrong.mac) == .init(ok: true, unlocked: false))
        // Another user takes the screen under the typing: nothing more, though the screen is locked.
        let taken = Screen()
        var away = taken.mac
        away.console = { taken.typed.count < 2 }
        precondition(!UnlockHelper.type(Array("aBé".utf8), on: away) && taken.typed == ["#51", "a"])
        // A character without a key: not one key, and for a grant the right password still counts.
        let missing = Screen()
        precondition(!UnlockHelper.type(Array("a@".utf8), on: missing.mac) && missing.typed.isEmpty)
        var other2 = missing.mac
        other2.layout = { [:] }
        precondition(UnlockHelper.answer(sealed, own: own, on: other2) == .refused("layout"))
        other2.check = { _ in true }
        precondition(UnlockHelper.answer(sealed, own: own, on: other2, grant: true) ==
            .init(ok: true, unlocked: false, code: "layout", verified: true))
        precondition(missing.typed.isEmpty)
        // For a grant the Mac checks first, with a made-up checker here. A wrong password is never typed.
        let refused = Screen()
        precondition(UnlockHelper.answer(sealed, own: own, on: refused.mac, grant: true) ==
            .init(ok: true, verified: false))
        precondition(refused.typed.isEmpty)
        let right = Screen()
        right.locked = false
        var mac = right.mac
        mac.check = { $0 == Array("Sample-unlock 1é".utf8) }
        precondition(UnlockHelper.answer(sealed, own: own, on: mac, grant: true) ==
            .init(ok: true, unlocked: true, verified: true))
        precondition(right.typed.isEmpty)
        precondition(UnlockHelper.refusal(console: false, locked: true, allowed: true) == "console")
        precondition(UnlockHelper.refusal(console: true, locked: false, allowed: true) == "not_locked")
        precondition(UnlockHelper.refusal(console: true, locked: true, allowed: false) == "permission")
        precondition(UnlockHelper.refusal(console: true, locked: true, allowed: true) == nil)
        print("Passed the unlock typing with a made-up screen, and the sealed vector.")
    }
}
