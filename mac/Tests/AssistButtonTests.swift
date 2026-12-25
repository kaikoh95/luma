import ApplicationServices
import Foundation

// Synthetic records only. Never call AssistCommand.run or query a real display.
@main
struct AssistButtonTests {
    typealias Node = AssistButton.Node<Int>
    typealias Window = AssistButton.Window

    static func denied<T>(_ work: () throws -> T) {
        do {
            _ = try work()
            fatalError("Expected a refusal")
        } catch let error as Failure {
            precondition(!error.detail.contains("SAMPLE_PRIVATE"))
        } catch {
            fatalError("Expected a user-facing failure")
        }
    }

    static func parse(_ payload: [String: String]) throws -> AssistCommand {
        try AssistCommand(JSONSerialization.data(withJSONObject: payload))
    }

    static func requests() throws {
        let signature = String(repeating: "ab01", count: 16)
        let scope = String(repeating: "ef92", count: 16)
        guard case .controls(nil, nil) = try parse(["op": "inspect"]),
              case .controls(scope, signature) = try parse(["op": "activate", "scope": scope, "signature": signature])
        else { fatalError("Wrong scoped operation") }
        denied { try parse(["op": "inspect", "scope": scope]) }
        denied { try parse(["op": "activate", "signature": signature]) }
        denied { try parse(["op": "activate", "signature": signature, "scope": scope.uppercased()]) }
        denied { try parse(["op": "activate", "signature": signature, "scope": scope, "label": "Save"]) }
        guard case .button("Café", nil) = try parse(["op": "locate", "label": "Café"]),
              case .button("OK", signature) = try parse(["op": "pressLabel", "label": "OK", "signature": signature])
        else { fatalError("Wrong operation") }
        _ = try parse(["op": "locate", "label": String(repeating: "🍎", count: 48)])
        for label in ["", " Save", "Save ", "S\nave", "\t", "a\u{202E}", "\u{f702}", "Cafe\u{301}",
                      "SAMPLE_PRIVATE\u{00}", String(repeating: "🍎", count: 49)] {
            denied { try parse(["op": "locate", "label": label]) }
        }
        denied { try AssistCommand(Data(#"{"op":"locate","label":"\uD800"}"#.utf8)) }
        denied { try parse(["op": "locate", "label": "Save", "signature": signature]) }
        denied { try parse(["op": "pressLabel", "label": "Save"]) }
        denied { try parse(["op": "pressLabel", "label": "Save", "signature": signature, "action": "AXConfirm"]) }
        for bad in [String(signature.dropLast()), signature + "a", signature.uppercased(), String(repeating: "g", count: 64)] {
            denied { try parse(["op": "pressLabel", "label": "Save", "signature": bad]) }
        }
    }

    static func scoped() throws {
        for bundle in ["com.apple.Safari", "com.google.Chrome", "com.apple.Terminal", "com.apple.systempreferences",
                       "org.mozilla.firefox", "local.luma.desktop", "com.googlecode.iterm2", "com.apple.Authenticator"] {
            precondition(!AssistButton.scopedApp(bundle: bundle, application: "Fixture", window: "Editor"))
        }
        precondition(AssistButton.scopedApp(bundle: "com.apple.TextEdit", application: "TextEdit", window: "Editor"))
        precondition(!AssistButton.scopedApp(bundle: "example.fixture", application: "Test", window: "Payment details"))
        // on the Mac: local.luma.mac, the name Luma under any bundle, and Luma as a web app of Safari and of Chrome are refused by permits or scopedApp
        let safariApp = "com.apple.Safari.WebApp.00000000-0000-0000-0000-000000000000"
        let chromeApp = "com.google.Chrome.app.abcdefghijklmnopabcdefghijklmnop"
        precondition(!AssistButton.permits(bundle: "local.luma.mac", application: "Fixture", window: "Editor", button: "Save"))
        for bundle in ["com.apple.TextEdit", "example.fixture", safariApp, chromeApp] {
            precondition(!AssistButton.permits(bundle: bundle, application: "Luma", window: "Editor", button: "Save"))
            precondition(!AssistButton.scopedApp(bundle: bundle, application: "Luma", window: "Editor"))
        }
        // A web app that carries another name is still a page of its browser.
        for bundle in [safariApp, chromeApp] {
            precondition(!AssistButton.scopedApp(bundle: bundle, application: "Fixture", window: "Editor"))
        }
        let tree = [
            Node(role: kAXWindowRole, children: [1, 2, 3, 4, 5, 6, 7, 8, 9]),
            Node(role: kAXTextFieldRole, title: "SAMPLE_PRIVATE", focused: true),
            Node(role: kAXCheckBoxRole, title: "Show grid"),
            Node(role: kAXRadioButtonRole, title: "Compact"),
            Node(role: kAXTabGroupRole, children: [10]),
            Node(role: kAXButtonRole, title: "Save"),
            Node(role: kAXButtonRole, title: "save"),
            Node(role: kAXButtonRole, title: "Allow"),
            Node(role: kAXButtonRole, title: "https://example.org"),
            Node(role: kAXButtonRole, title: "New"),
            Node(role: kAXRadioButtonRole, title: "General")
        ]
        let scan = try AssistButton.walkControls(in: 0) { i, _ in tree[i] }
        let hits = try AssistButton.unique(scan.hits, label: nil)
        precondition(hits.map(\.kind) == ["checkbox", "radio", "tab", "button"])
        precondition(hits.map(\.title) == ["Show grid", "Compact", "General", "New"])
        let scope = try AssistButton.digest(AssistButton.Scope(display: 1, pid: 2, launched: 3, bundle: "test", window: 4))
        let other = try AssistButton.digest(AssistButton.Scope(display: 1, pid: 2, launched: 3, bundle: "test", window: 5))
        precondition(scope != other && AssistButton.validSignature(scope))
        let rect = CGRect(x: 10, y: 10, width: 100, height: 80)
        let mark = AssistButton.Control(path: [1], role: kAXCheckBoxRole, subrole: "", identifier: "SAMPLE_PRIVATE", bounds: rect)
        var match = AssistButton.Match(display: 1, screen: rect, pid: 2, launched: 3, bundle: "test", application: "Fixture",
                                       windowID: 4, window: rect, windowTitle: "SAMPLE_PRIVATE", title: "Show grid",
                                       button: mark, focus: mark, kind: "checkbox", checked: false)
        let signature = try match.signature()
        let reply = AssistCommand.Reply(ok: true, application: "Fixture", scope: scope, controls: [
            .init(label: match.title, role: "checkbox", signature: signature, checked: false)
        ])
        let body = String(decoding: try JSONEncoder().encode(reply), as: UTF8.self)
        precondition(!body.contains("SAMPLE_PRIVATE") && body.contains("Show grid") && body.contains("checked"))
        var presses = 0
        match.checked = true
        denied { try match.reply(expected: signature) { presses += 1 } }
        match.checked = nil
        denied { try match.reply(expected: signature) { presses += 1 } }
        precondition(presses == 0)
        match.checked = false
        _ = try match.reply(expected: signature) { presses += 1 }
        precondition(presses == 1)
    }

    static func traversal() throws {
        let root = Node(role: kAXWindowRole, children: [1, 2])
        let group = Node(role: kAXGroupRole, children: [3])
        let target = Node(role: kAXButtonRole, title: "Café")
        let field = Node(role: kAXTextFieldRole, title: "Café", focused: true)
        let tree = [root, group, field, target]
        let found = try AssistButton.find("CAFÉ", in: 0) { i, _ in tree[i] }
        precondition(found.element == 3 && found.path == [0, 0] && found.focus == [1])
        for wrong in ["Cafe", "Caf", "Café aux", "SAMPLE_PRIVATE"] {
            denied { try AssistButton.find(wrong, in: 0) { i, _ in tree[i] } }
        }
        for other in [Node(role: kAXButtonRole, title: "CAFÉ", focused: true),
                      Node(role: kAXTextFieldRole, subrole: kAXSecureTextFieldSubrole, focused: true),
                      Node(role: kAXSheetRole, focused: true),
                      Node(role: kAXWindowRole, subrole: kAXDialogSubrole, focused: true),
                      Node(role: "AXWebArea", focused: true), Node(role: kAXTextFieldRole)] {
            denied { try AssistButton.find("Café", in: 0) { i, _ in i == 2 ? other : tree[i] } }
        }
        denied { try AssistButton.find("Café", in: 0) { i, _ in
            if i == 2 { throw AssistButton.changed }
            return tree[i]
        }}
        denied { try AssistButton.find("Go", in: 0) { i, _ in Node(role: kAXGroupRole, children: [i]) } }
        denied { try AssistButton.find("Go", in: 0) { _, _ in Node(role: kAXGroupRole, children: Array(1...400)) } }
        denied { try AssistButton.checkAction(enabled: false, actions: [kAXPressAction]) }
        denied { try AssistButton.checkAction(enabled: nil, actions: [kAXPressAction]) }
        denied { try AssistButton.checkAction(enabled: true, actions: ["AXShowMenu"]) }
        try AssistButton.checkAction(enabled: true, actions: [kAXPressAction])
    }

    static func verification() throws {
        let screen = CGRect(x: 0, y: 0, width: 900, height: 600)
        let frame = CGRect(x: 25, y: 40, width: 700, height: 510)
        let box = CGRect(x: 180, y: 135, width: 90, height: 30)
        let front = Window(id: 40, pid: 7, layer: 0, frame: frame)
        let indicator = Window(id: 7, pid: 10, layer: 12, frame: CGRect(x: 650, y: 0, width: 110, height: 26))
        let covered = Window(id: 8, pid: 10, layer: 20, frame: box.insetBy(dx: 30, dy: 10))
        let selected = try AssistButton.windowID([indicator, front], pid: 7, frame: frame, button: box)
        precondition(selected == 40)
        for windows in [[front, front], [covered, front], [indicator], []] {
            denied { try AssistButton.windowID(windows, pid: 7, frame: frame, button: box) }
        }
        let control = AssistButton.Control(path: [2, 1], role: kAXButtonRole, subrole: "", identifier: "button", bounds: box)
        let match = AssistButton.Match(display: 6, screen: screen, pid: 7, launched: 3001,
                                       bundle: "test.synthetic", application: "Fixture", windowID: 40, window: frame,
                                       windowTitle: "SAMPLE_PRIVATE", title: "Save", button: control, focus: control)
        var attempts = 0
        let located = try match.reply(expected: nil) { attempts += 1 }
        precondition(attempts == 0 && located.ok && located.x == 0.25 && located.y == 0.25)
        guard let digest = located.signature, AssistButton.validSignature(digest) else { fatalError("Missing signature") }
        let payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(located)) as! [String: Any]
        precondition(Set(payload.keys) == ["ok", "x", "y", "signature", "application"] && located.application == "Fixture")
        typealias Change = (inout AssistButton.Match) -> Void
        let moves: [Change] = [
            { $0.pid += 1 }, { $0.launched += 1 }, { $0.display += 1 }, { $0.screen.size.width += 1 },
            { $0.windowID += 1 }, { $0.windowTitle += " changed" }, { $0.window.origin.x += 1 },
            { $0.title = "save" }, { $0.button.path = [2, 0] }, { $0.button.identifier = "replacement" },
            { $0.button.bounds.origin.x += 0.5 }, { $0.focus.path = [1] }, { $0.focus.bounds.origin.y += 1 }
        ]
        for change in moves {
            var moved = match
            change(&moved)
            denied { try moved.reply(expected: digest) { attempts += 1 } }
        }
        for change: (inout AssistButton.Match) -> Void in [
            { $0.bundle = "local.luma.mac" }, { $0.bundle = "com.apple.systempreferences" },
            { $0.bundle = "com.apple.SecurityAgent" }, { $0.windowTitle = "Sign in" },
            { $0.title = "Unlock" }, { $0.title = "Allow" }, { $0.button.role = kAXTextFieldRole },
            { $0.button.bounds.origin.x = 920 }, { $0.focus.bounds.origin.y = -200 }
        ] {
            var deniedMatch = match
            change(&deniedMatch)
            denied { try deniedMatch.reply(expected: nil) { attempts += 1 } }
        }
        precondition(attempts == 0)
        let reply = try match.reply(expected: digest) { attempts += 1 }
        let receipt = try JSONSerialization.jsonObject(with: JSONEncoder().encode(reply)) as! [String: Bool]
        precondition(attempts == 1 && receipt == ["ok": true])
        denied { try match.reply(expected: digest) { attempts += 1; throw AssistButton.changed } }
        precondition(attempts == 2, "Never retry a failed press")
    }

    static func displays() throws {
        // A physical power switch is not a reliable signal. macOS must still
        // report an online, awake, drawable desktop for capture and input.
        precondition(ShareDisplay.classify(online:true,asleep:false,active:true,drawable:true) == .ready)
        precondition(ShareDisplay.classify(online:true,asleep:true,active:true,drawable:true) == .asleep)
        precondition(ShareDisplay.classify(online:false,asleep:true,active:false,drawable:false) == .missing)
        precondition(ShareDisplay.classify(online:true,asleep:false,active:false,drawable:true) == .inactive)
        precondition(ShareDisplay.classify(online:true,asleep:false,active:true,drawable:false) == .inactive)
        precondition(ShareDisplay.ready.reason == nil)
        precondition(ShareDisplay.classifyConsole(locked:true,secureInput:true,current:false) == .locked)
        precondition(ShareDisplay.classifyConsole(locked:false,secureInput:false,current:false) == .consoleUnavailable)
        precondition(ShareDisplay.classifyConsole(locked:false,secureInput:false,current:true) == nil)
        for (issue,code) in [(ShareDisplay.missing,"display"),(.asleep,"asleep"),(.inactive,"display"),
                             (.locked,"locked"),(.consoleUnavailable,"console"),(.capture,"capture")] {
            let response = AssistCommand.Reply(ok:false,error:issue.message,screenReason:issue.reason)
            let data = try JSONSerialization.jsonObject(with:JSONEncoder().encode(response)) as! [String:Any]
            precondition(data.count == 3 && data["screenReason"] as? String == code && !issue.message.isEmpty)
        }
        print("PASS Synthetic Mac display availability and bounded session stop reasons")
    }

    static func consoleWithFlag() throws {
        // Secure Input protects keyboard events. It says nothing about the screen.
        for locked in [false, true] {
            for current in [false, true] {
                precondition(ShareDisplay.classifyConsole(locked:locked,secureInput:true,current:current) ==
                             ShareDisplay.classifyConsole(locked:locked,secureInput:false,current:current))
            }
        }
        precondition((ShareDisplay.classifyConsole(locked:false,secureInput:true,current:true) ?? .ready) == .ready)
        precondition(ShareDisplay.classifyConsole(locked:true,secureInput:true,current:true) == .locked)
        precondition(ShareDisplay.classifyConsole(locked:false,secureInput:true,current:false) == .consoleUnavailable)
        precondition(ShareDisplay.classify(online:true,asleep:true,active:true,drawable:true) == .asleep)
        for issue in [ShareDisplay.ready, .missing, .asleep, .inactive, .locked, .consoleUnavailable, .capture] {
            precondition(issue.reason != "secure-input")
        }
        print("classifyConsole with the flag set answers ready where the screen is there. Locked, another console and asleep answer as before")
    }

    static func refusedPress() throws {
        var sent = 0
        do {
            try AssistButton.press(secureInput: true) { sent += 1; return true }
            fatalError("Expected a refusal")
        } catch let error as Failure {
            precondition(error.detail == AssistButton.secureInput.detail && error.detail.contains("Secure Input"))
            for other in [AssistButton.changed, AssistButton.restricted, AssistButton.unavailable, AssistButton.complex] {
                precondition(error.detail != other.detail)
            }
        }
        precondition(sent == 0, "A refused press is never sent")
        // It is the answer to that one press: no screenReason, so no session ends.
        let reply = AssistCommand.Reply(ok:false,error:AssistButton.secureInput.detail)
        let data = try JSONSerialization.jsonObject(with:JSONEncoder().encode(reply)) as! [String:Any]
        precondition(data.count == 2 && data["screenReason"] == nil)
        try AssistButton.press(secureInput: false) { sent += 1; return true }
        precondition(sent == 1)
        denied { try AssistButton.press(secureInput: false) { false } }
        print("one press that needs the keyboard while the flag is set gives its own reason, and the press after it works")
    }

    // The messages of a live drag, and its button with a clock that is moved by hand. Nothing is posted.
    static func drags() throws {
        for (op, phase) in [("dragStart", DragPhase.dragStart), ("dragMove", .dragMove), ("dragEnd", .dragEnd)] {
            guard case .drag(phase, CGPoint(x: 0.5, y: 1)) = try AssistCommand(Data(
                "{\"op\":\"\(op)\",\"x\":0.5,\"y\":1,\"own\":true}".utf8)) else { fatalError("Wrong drag") }
        }
        guard case .release = try parse(["op": "release"]) else { fatalError("Wrong release") }
        for bad in [#"{"op":"dragStart","x":1.1,"y":0}"#, #"{"op":"dragMove","x":0}"#,
                    #"{"op":"dragEnd","x":0,"y":0,"endX":1}"#, #"{"op":"release","x":0}"#] {
            denied { try AssistCommand(Data(bad.utf8)) }
        }
        var waits: [() -> Void] = []
        var called = 0
        var allowed: [TimeInterval] = []
        let button = HeldButton { seconds, work in
            allowed.append(seconds)
            waits.append(work)
            return { called += 1 }
        }
        var ups: [CGPoint] = []
        let area = CGRect(x: 0, y: 0, width: 101, height: 101)
        let view = ScreenView()
        button.begin(area: area, view: view, at: .zero) { ups.append($0) }
        button.move(to: CGPoint(x: 1, y: 1), view: view) { _ in }
        // The wait that the move replaced lets nothing go. The one that stands does, once, where the pointer is.
        waits[0]()
        precondition(ups.isEmpty)
        waits[1]()
        waits[1]()
        precondition(ups == [CGPoint(x: 100, y: 100)])
        // Nothing moves or presses after it.
        button.move(to: .zero, view: view) { _ in fatalError("A released drag moved") }
        button.letGo()
        precondition(ups.count == 1)
        button.begin(area: area, view: view, at: .zero) { ups.append($0) }
        button.move(to: .zero, view: ScreenView(window: 7)) { _ in fatalError("Another view was dragged") }
        precondition(ups.count == 2 && called > 0)
        allowed = []
        button.begin(area: area, view: view, at: .zero, silence: HeldButton.relayedSilence) { _ in }
        button.move(to: .zero, view: view) { _ in }
        button.letGo()
        precondition(allowed == [4, 1.5])
    }

    // A pipe whose writing end is closed says so, and one that waits for a line does not.
    static func pipes() throws {
        let pipe = Pipe()
        precondition(!AssistCommand.hungUp(pipe.fileHandleForReading.fileDescriptor))
        try pipe.fileHandleForWriting.close()
        precondition(AssistCommand.hungUp(pipe.fileHandleForReading.fileDescriptor))
    }

    static func main() throws {
        try pipes()
        try drags()
        try consoleWithFlag()
        try refusedPress()
        try displays()
        try requests()
        try traversal()
        try scoped()
        try verification()
        print("PASS synthetic labeled buttons and scoped controls, visibility, digest binding and one-shot AX dispatch")
    }
}
