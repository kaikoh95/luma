import AppKit
import Foundation

// No prompt of macOS and no sheet on the screen: ask and authenticate are the test's own.
@MainActor
private final class FakeHub: PressHub {
    var ready = true
    var card = card1
    var asked: [String] = []
    var sent: [(PressCard, Bool)] = []
    func pressCard(_ handoff: String) async throws -> PressCard {
        asked.append(handoff)
        return card
    }
    func press(_ card: PressCard, approve: Bool) throws { sent.append((card, approve)) }
}

private let id = "hand_abcdefgh12345678"
private let jobID = "press_abcdefgh12345678"
private let card1 = PressCard(handoff: id, digest: "digest-1", title: "Press a button", label: "Desk agent",
                              lines: [.init(label: "Goal", text: "Line text that only the card holds")],
                              files: ["sha-one", "sha-two"])

private final class Flag: @unchecked Sendable { var set = false }

/// A call of macOS that never answers, not even to a cancel.
private func never(_ cancelled: Flag) async -> Bool {
    await withTaskCancellationHandler {
        await withUnsafeContinuation { (_: UnsafeContinuation<Bool, Never>) in }
    } onCancel: { cancelled.set = true }
}

@MainActor
private func prompt(_ hub: PressHub, choice: PressPrompt.Choice = .approve, answer: Bool = true) -> PressPrompt {
    let press = PressPrompt(hub: hub, window: { nil })
    press.ask = { _ in choice }
    press.authenticate = { _ in answer }
    press.interruptions = []
    return press
}

@MainActor
private func until(_ what: String, _ done: () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(10)
    while !done() {
        precondition(Date() < deadline, "Timed out: \(what)")
        try await Task.sleep(nanoseconds: 10_000_000)
    }
}

@MainActor
private func test(_ title: String, _ body: @MainActor () async throws -> Void) async throws {
    print("test: \(title)")
    fflush(stdout)
    try await body()
}

/// The real class Hub on a made-up bundle whose hub/server.js is a stub.
@MainActor
private struct StubHub {
    let root: URL
    let hub = Hub()

    static let server = """
    const fs = require('node:fs')
    // The first line is the app's start line. What follows it is kept for the test.
    let start, data = ''
    process.stdin.on('data', d => {
      data += d
      const at = data.indexOf('\\n')
      if (!start && at >= 0) { start = JSON.parse(data.slice(0, at)); data = data.slice(at + 1) }
      if (start && data) { fs.appendFileSync('lines', data); data = '' }
    }).on('end', () => process.exit())
    fs.writeFileSync('args.json', JSON.stringify(process.execArgv))
    require('node:http').createServer((q, r) => {
      if (!start) { r.statusCode = 503; return r.end() }
      if (q.url === '/health') { r.setHeader('X-Luma-Instance', start.instance); return r.end('ok') }
      const native = q.headers.authorization === 'Bearer ' + start.token + '.' + start.proof
      if (!native || q.headers.origin || q.url !== '/v1/host/card/\(id)') { r.statusCode = 404; return r.end() }
      r.end(fs.readFileSync('card.json'))
    }).listen(Number(fs.readFileSync('port', 'utf8')), '127.0.0.1')
    """

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("luma-press-" + UUID().uuidString)
        let contents = root.appendingPathComponent("mac/bin/Luma.app/Contents")
        for folder in [root.appendingPathComponent("hub"), contents.appendingPathComponent("Resources")] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let which = Process(), out = Pipe()
        which.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        which.arguments = ["node", "-p", "process.execPath"]
        which.standardOutput = out
        try which.run()
        let node = out.fileHandleForReading.readDataToEndOfFile()
        which.waitUntilExit()
        let plist = try PropertyListSerialization.data(fromPropertyList: ["CFBundleIdentifier": "test.luma.press"],
                                                       format: .xml, options: 0)
        try plist.write(to: contents.appendingPathComponent("Info.plist"))
        try node.write(to: contents.appendingPathComponent("Resources/node-path"))
        try Data(Self.server.utf8).write(to: root.appendingPathComponent("hub/server.js"))
        let card: [String: Any] = ["handoff": id, "digest": "digest-1", "title": "Press a button", "label": NSNull(),
                                   "lines": [["label": "Goal", "text": "Do it"]], "files": ["sha-one", "sha-two"]]
        try JSONSerialization.data(withJSONObject: card).write(to: root.appendingPathComponent("card.json"))
        let port = freePort()
        try Data(String(port).utf8).write(to: root.appendingPathComponent("port"))
        LocalServer.origin = URL(string: "http://127.0.0.1:\(port)/")!
    }

    private func freePort() -> UInt16 {
        let socketID = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(socketID) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                precondition(bind(socketID, $0, size) == 0)
                precondition(getsockname(socketID, $0, &size) == 0)
            }
        }
        return UInt16(bigEndian: address.sin_port)
    }

    func start() async throws {
        guard let bundle = Bundle(url: root.appendingPathComponent("mac/bin/Luma.app")) else {
            preconditionFailure("No bundle")
        }
        try await hub.start(bundle: bundle)
    }
    func read(_ name: String) -> String {
        (try? String(contentsOf: root.appendingPathComponent(name), encoding: .utf8)) ?? ""
    }
    func end() {
        hub.stop()
        try? FileManager.default.removeItem(at: root)
    }
}

@main
@MainActor
struct PressPromptTests {
    static func main() async throws {
        _ = NSApplication.shared

        try await test("yes sends one line with the five fields and the files of the card") {
            let stub = try StubHub()
            defer { stub.end() }
            try await stub.start()
            let press = prompt(stub.hub)
            let outcome = await press.open(id)
            precondition(outcome == .sent, "\(outcome)")
            try await until("the line") { stub.read("lines").hasSuffix("\n") }
            try await Task.sleep(nanoseconds: 200_000_000)
            let lines = stub.read("lines").split(separator: "\n")
            precondition(lines.count == 1)
            let line = try JSONSerialization.jsonObject(with: Data(lines[0].utf8)) as! [String: Any]
            precondition(Set(line.keys) == ["type", "handoff", "digest", "decision", "shown"])
            precondition(line["type"] as? String == "press" && line["handoff"] as? String == id)
            precondition(line["digest"] as? String == "digest-1" && line["decision"] as? String == "approve")
            precondition(line["shown"] as? [String] == ["sha-one", "sha-two"])
        }

        try await test("the real hub starts with its debugger shut, reads a card and throws once stopped") {
            let stub = try StubHub()
            defer { stub.end() }
            try await stub.start()
            let flags = try JSONSerialization.jsonObject(with: Data(stub.read("args.json").utf8)) as! [String]
            precondition(flags.contains("--disable-sigusr1"), "\(flags)")
            let card = try await stub.hub.pressCard(id)
            precondition(card.label == nil && card.lines == [.init(label: "Goal", text: "Do it")])
            let unknown = await prompt(stub.hub).open("hand_unknown123")
            precondition(unknown == .unavailable)
            stub.hub.stop()
            precondition((try? stub.hub.press(card, approve: true)) == nil)
        }

        try await test("no, an error, a cancel and a hub that stopped while macOS asked send none") {
            struct Refused: Error {}
            let hub = FakeHub()
            let no = await prompt(hub, answer: false).open(id)
            let failing = prompt(hub)
            failing.authenticate = { _ in throw Refused() }
            let error = await failing.open(id)
            let cancelling = prompt(hub, choice: .cancel)
            cancelling.authenticate = { _ in preconditionFailure("A cancel asks nothing of macOS") }
            let cancel = await cancelling.open(id)
            let stopping = prompt(hub)
            stopping.authenticate = { _ in hub.ready = false; return true }
            let stopped = await stopping.open(id)
            precondition([no, error, cancel, stopped] == [.cancelled, .cancelled, .cancelled, .cancelled])
            precondition(hub.sent.isEmpty)
        }

        try await test("a decline asks macOS too") {
            let hub = FakeHub()
            var asks = 0
            let press = prompt(hub, choice: .decline)
            press.authenticate = { _ in asks += 1; return true }
            let first = await press.open(id), second = await press.open(id)
            precondition(first == .sent && second == .sent && asks == 2)
            precondition(hub.sent.map { $0.1 } == [false, false])
            let refusing = prompt(hub, choice: .decline, answer: false)
            let refused = await refusing.open(id)
            precondition(refused == .cancelled && hub.sent.count == 2)
        }

        try await test("two opens at once: the second is busy") {
            let hub = FakeHub()
            let press = prompt(hub)
            var waiting: CheckedContinuation<Bool, Never>?
            press.authenticate = { _ in await withCheckedContinuation { waiting = $0 } }
            let first = Task { await press.open(id) }
            try await until("macOS asked") { waiting != nil }
            let second = await press.open(id)
            precondition(second == .busy && hub.asked.count == 1)
            waiting?.resume(returning: true)
            let outcome = await first.value
            precondition(outcome == .sent && hub.sent.count == 1)
        }

        try await test("a card with another handoff than the one asked for is refused") {
            let hub = FakeHub()
            let press = prompt(hub)
            press.ask = { _ in preconditionFailure("Nothing is shown") }
            let other = await press.open("hand_zzzzzzzz")
            precondition(other == .unavailable && hub.asked == ["hand_zzzzzzzz"])
            for bad in ["hand_short", "other_abcdefgh", "hand_abcdefgh/..", id + "\n",
                        "hand_" + String(repeating: "a", count: 65)] {
                let outcome = await press.open(bad)
                precondition(outcome == .unavailable, bad)
            }
            precondition(hub.asked.count == 1 && hub.sent.isEmpty)
        }

        try await test("the reason names decision, title and label and nothing else of the card") {
            let hub = FakeHub()
            var reasons: [String] = []
            for (choice, label) in [(PressPrompt.Choice.approve, "Desk agent"), (.decline, nil)] {
                hub.card = PressCard(handoff: id, digest: card1.digest, title: card1.title, label: label,
                                     lines: card1.lines, files: card1.files)
                let press = prompt(hub, choice: choice)
                press.authenticate = { reasons.append($0); return true }
                _ = await press.open(id)
            }
            precondition(reasons == [#"Approve "Press a button" for Desk agent"#, #"Decline "Press a button""#],
                         "\(reasons)")
        }

        try await test("the text view is plain, read-only and has no link, and Approve is off until the end of a long text is in view") {
            @MainActor func parts(_ text: String) -> (NSAlert, NSScrollView, NSTextView) {
                let alert = PressPrompt.alert(PressCard(handoff: id, digest: "d", title: "T", label: "L",
                                                        lines: [.init(label: "Goal", text: text)], files: []))
                let scroll = alert.accessoryView as! NSScrollView
                return (alert, scroll, scroll.documentView as! NSTextView)
            }
            let (alert, scroll, view) = parts(String(repeating: "See https://example.com/a [b](https://c.example)\n",
                                                     count: 400))
            precondition(alert.messageText == "T" && alert.informativeText == "L")
            precondition(!view.isEditable && !view.isRichText && !view.isAutomaticLinkDetectionEnabled
                         && !view.isAutomaticDataDetectionEnabled)
            view.textStorage!.enumerateAttribute(.link, in: NSRange(location: 0, length: view.textStorage!.length)) {
                value, _, _ in precondition(value == nil)
            }
            precondition(view.string.contains("[b](https://c.example)"))
            precondition(alert.buttons.map(\.title) == ["Cancel", "Approve", "Decline"])
            precondition(alert.buttons[0].keyEquivalent == "\r" && alert.buttons[1].keyEquivalent != "\r")
            precondition(!alert.buttons[1].isEnabled, "Approve is off at the top")
            @MainActor func scrollTo(_ y: CGFloat) {
                scroll.contentView.scroll(to: NSPoint(x: 0, y: y))
                scroll.reflectScrolledClipView(scroll.contentView)
            }
            let end = view.frame.height - scroll.contentView.bounds.height
            precondition(end > 1000, "The text is long: \(end)")
            scrollTo(end / 2)
            precondition(!alert.buttons[1].isEnabled, "Approve is off in the middle")
            scrollTo(end)
            precondition(alert.buttons[1].isEnabled, "Approve is on at the end")
            scrollTo(0)
            precondition(alert.buttons[1].isEnabled, "The end has been in view")
            precondition(parts("Short").0.buttons[1].isEnabled, "A text that fits is in view at once")
        }

        try await test("an interruption between ask and the answer is told, posted in the test's own NotificationCenter") {
            let center = NotificationCenter(), name = Notification.Name("test.locked")
            let hub = FakeHub()
            let asking = prompt(hub)
            asking.interruptions = [(center, name)]
            asking.ask = { _ in center.post(name: name, object: nil); return .approve }
            let duringSheet = await asking.open(id)
            let cancelled = Flag()
            let waiting = prompt(hub)
            waiting.interruptions = [(center, name)]
            var reached = false
            waiting.authenticate = { _ in reached = true; return await never(cancelled) }
            let task = Task { await waiting.open(id) }
            try await until("macOS asked") { reached }
            center.post(name: name, object: nil)
            let duringPrompt = await task.value
            precondition(duringSheet == .interrupted && duringPrompt == .interrupted && cancelled.set)
            precondition(hub.sent.isEmpty)
            // An interruption that is over before the next open does not count against it.
            center.post(name: name, object: nil)
            waiting.authenticate = { _ in true }
            let next = await waiting.open(id)
            precondition(next == .sent)
        }

        try await test("no test calls evaluatePolicy: the source of the test holds no LA" + "Context") {
            let source = try String(contentsOfFile: #filePath, encoding: .utf8)
            precondition(!source.contains("LA" + "Context") && !source.contains("import Local" + "Authentication"))
        }

        try await test("an authenticate that never answers: open returns cancelled at the limit, which the test sets short, its task was cancelled, and the next open is not busy") {
            let hub = FakeHub()
            let press = prompt(hub)
            let cancelled = Flag()
            press.limit = 0.2
            press.authenticate = { _ in await never(cancelled) }
            let started = Date()
            let outcome = await press.open(id)
            precondition(outcome == .cancelled && cancelled.set && hub.sent.isEmpty)
            precondition(Date().timeIntervalSince(started) < 5)
            press.authenticate = { _ in true }
            let next = await press.open(id)
            precondition(next == .sent)
        }

        try await test("a goal with a line feed and 'Address: x' adds no label: that line is indented and not bold") {
            let long = String(repeating: "word ", count: 80)
            let alert = PressPrompt.alert(PressCard(handoff: id, digest: "d", title: "T", label: nil, lines: [
                .init(label: "Goal", text: "first\nAddress: x\u{2028}Address: y\r\n" + long),
                .init(label: "Field: a\nAddress: z", text: "שלום Address: w"),
            ], files: []))
            let view = (alert.accessoryView as! NSScrollView).documentView as! NSTextView
            let storage = view.textStorage!, string = view.string as NSString
            @MainActor func style(_ part: String) -> (bold: Bool, paragraph: NSParagraphStyle) {
                let at = string.range(of: part).location
                precondition(at != NSNotFound, part)
                let font = storage.attribute(.font, at: at, effectiveRange: nil) as! NSFont
                let paragraph = storage.attribute(.paragraphStyle, at: at, effectiveRange: nil) as! NSParagraphStyle
                return (font.fontDescriptor.symbolicTraits.contains(.bold), paragraph)
            }
            for label in ["Goal", "Field: a Address: z"] {
                let found = style(label)
                precondition(found.bold && found.paragraph.firstLineHeadIndent == 0 && found.paragraph.headIndent > 0)
            }
            for text in ["first", "Address: x", "Address: y", "word", "שלום"] {
                let found = style(text)
                precondition(!found.bold && found.paragraph.firstLineHeadIndent > 0, text)
                precondition(found.paragraph.headIndent == found.paragraph.firstLineHeadIndent, text)
                precondition(found.paragraph.baseWritingDirection == .leftToRight, text)
            }
            precondition(string.contains(long), "Every long text is whole")
        }

        try await test("a job card with each word: the button and the reason carry it, and there is no Decline beside it. A card of step 3 is as before") {
            for word in ["Approve", "Decline", "Save", "Discard", "Choose", "Send"] {
                let job = PressCard(handoff: jobID, digest: "d", title: "T", label: "L", lines: card1.lines,
                                    files: [], yes: word)
                precondition(PressPrompt.alert(job).buttons.map(\.title) == ["Cancel", word], word)
                let hub = FakeHub()
                hub.card = job
                var reasons: [String] = []
                let press = prompt(hub)
                press.authenticate = { reasons.append($0); return true }
                let outcome = await press.open(jobID)
                precondition(outcome == .sent && reasons == ["\(word) \"T\" for L"], "\(word) \(reasons)")
                precondition(hub.sent.map { $0.1 } == [true])
            }
            precondition(PressPrompt.alert(card1).buttons.map(\.title) == ["Cancel", "Approve", "Decline"])
        }

        try await test("with a made-up authenticate: cancel and 120 s give cancelled. A lock while the sheet is up, then the button, and a lock while macOS asks give interrupted, and nothing is sent") {
            let center = NotificationCenter(), name = Notification.Name("test.lock")
            let hub = FakeHub()
            @MainActor func watched(_ choice: PressPrompt.Choice = .approve) -> PressPrompt {
                let press = prompt(hub, choice: choice)
                press.interruptions = [(center, name)]
                return press
            }
            let cancelling = watched()
            cancelling.authenticate = { _ in throw CancellationError() }
            let cancel = await cancelling.open(id)
            let late = watched()
            precondition(late.limit == 120)
            late.limit = 0
            let flag = Flag()
            late.authenticate = { _ in await never(flag) }
            let limit = await late.open(id)
            precondition(cancel == .cancelled && limit == .cancelled)
            let atSheet = watched()
            atSheet.ask = { _ in center.post(name: name, object: nil); return .approve }
            atSheet.authenticate = { _ in preconditionFailure("Nothing can be sent, so macOS is not asked") }
            let sheet = await atSheet.open(id)
            let dropped = watched(.cancel)
            dropped.ask = { _ in center.post(name: name, object: nil); return .cancel }
            let stays = await dropped.open(id)
            let asking = watched()
            asking.authenticate = { _ in center.post(name: name, object: nil); return true }
            let during = await asking.open(id)
            precondition(sheet == .interrupted && during == .interrupted && stays == .cancelled)
            precondition(hub.sent.isEmpty)
        }

        try await test("Escape and Return, each as a key event on the sheet, close it as Cancel") {
            // The sheet is built and never presented, so nothing comes on the screen. Each button's action is
            // replaced, to record which one a key reaches. The first button of a sheet is what it answers as Cancel.
            final class Pressed: NSObject {
                var titles: [String] = []
                @objc func press(_ button: NSButton) { titles.append(button.title) }
            }
            for card in [card1, PressCard(handoff: jobID, digest: "d", title: "T", label: nil,
                                          lines: card1.lines, files: [], yes: "Send")] {
                for (characters, code) in [("\u{1b}", UInt16(53)), ("\r", UInt16(36))] {
                    let alert = PressPrompt.alert(card), pressed = Pressed()
                    for button in alert.buttons {
                        button.target = pressed
                        button.action = #selector(Pressed.press)
                    }
                    let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                                                 windowNumber: alert.window.windowNumber, context: nil,
                                                 characters: characters, charactersIgnoringModifiers: characters,
                                                 isARepeat: false, keyCode: code)!
                    precondition(alert.window.performKeyEquivalent(with: event), "Key \(code) is taken")
                    precondition(pressed.titles == ["Cancel"], "\(code) \(pressed.titles)")
                    precondition(!alert.window.isVisible)
                }
            }
        }

        try await test("a job card for a decline: after the owner's yes the message answers sent, and nothing in the app calls it refused") {
            let hub = FakeHub()
            hub.card = PressCard(handoff: jobID, digest: "d", title: "T", label: nil, lines: [], files: [],
                                 yes: "Decline")
            let outcome = await prompt(hub).open(jobID)
            // The message answers with the outcome's own name.
            precondition("\(outcome)" == "sent" && hub.sent.map { $0.1 } == [true])
        }

        print("PressPrompt tests passed")
    }
}
