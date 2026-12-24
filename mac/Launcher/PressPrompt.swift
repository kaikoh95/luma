import AppKit
import Foundation
import LocalAuthentication

/// Shows the card of a press, asks macOS for the owner and hands the answer to
/// the hub. The message lumaPress of the dashboard opens it.
@MainActor
final class PressPrompt {
    enum Outcome { case sent, cancelled, interrupted, busy, unavailable }
    enum Choice { case approve, decline, cancel }

    private let hub: PressHub
    private let window: () -> NSWindow?
    private var running = false

    // Only test sources set these four.
    lazy var ask: (PressCard) async -> Choice = { [weak self] card in await self?.sheet(card) ?? .cancel }
    /// A new context for each call: no earlier proof counts for this one.
    var authenticate: (String) async throws -> Bool = { reason in
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
        // Invalidating the context takes the prompt of macOS away.
        return try await withTaskCancellationHandler {
            try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        } onCancel: { context.invalidate() }
    }
    var limit: TimeInterval = 120
    var interruptions: [(NotificationCenter, Notification.Name)] = [
        (NSWorkspace.shared.notificationCenter, NSWorkspace.willSleepNotification),
        (NSWorkspace.shared.notificationCenter, NSWorkspace.screensDidSleepNotification),
        (NSWorkspace.shared.notificationCenter, NSWorkspace.sessionDidResignActiveNotification),
        (DistributedNotificationCenter.default(), Notification.Name("com.apple.screenIsLocked")),
    ]

    init(hub: PressHub, window: @escaping () -> NSWindow?) {
        self.hub = hub
        self.window = window
    }

    func open(_ handoff: String) async -> Outcome {
        guard !running else { return .busy }
        running = true
        defer { running = false }
        guard handoff.range(of: "^(hand|press)_[A-Za-z0-9_-]{8,64}$", options: .regularExpression)
                == handoff.startIndex..<handoff.endIndex,
              let card = try? await hub.pressCard(handoff), card.handoff == handoff else { return .unavailable }

        var interrupted = false
        var waiting: Proof?
        let watches = interruptions.map { center, name in
            Watch(center, name) {
                interrupted = true
                waiting?.end(false)
            }
        }
        defer { watches.forEach { $0.stop() } }

        let choice = await ask(card)
        guard choice != .cancel else { return .cancelled }
        // After an interruption nothing can be sent, so macOS is not asked.
        guard !interrupted else { return .interrupted }
        let reason = (choice == .approve ? card.yes ?? "Approve" : "Decline") + " \"\(card.title)\""
            + (card.label.map { " for \($0)" } ?? "")
        let proof = Proof()
        waiting = proof
        let proven = await proof.wait(limit: limit, reason: reason, authenticate: authenticate)
        guard proven else { return interrupted ? .interrupted : .cancelled }
        guard hub.ready else { return .cancelled }
        guard !interrupted else { return .interrupted }
        do { try hub.press(card, approve: choice == .approve) } catch { return .unavailable }
        return .sent
    }

    /// The card as a sheet, built and not yet shown.
    static func alert(_ card: PressCard) -> NSAlert {
        let alert = NSAlert()
        alert.messageText = card.title
        alert.informativeText = card.label ?? ""
        let cancel = alert.addButton(withTitle: "Cancel")
        cancel.keyEquivalent = "\r"
        // A job card has its own word and nothing to decline.
        let approve = alert.addButton(withTitle: card.yes ?? "Approve")
        approve.isEnabled = false
        if card.yes == nil { alert.addButton(withTitle: "Decline") }
        alert.accessoryView = CardText(card.lines, cancel: cancel) { approve.isEnabled = true }
        alert.layout()
        return alert
    }

    private func sheet(_ card: PressCard) async -> Choice {
        guard let window = window(), window.attachedSheet == nil else { return .cancel }
        switch await Self.alert(card).beginSheetModal(for: window) {
        case .alertSecondButtonReturn: return .approve
        case .alertThirdButtonReturn: return .decline
        default: return .cancel
        }
    }

    /// One call of macOS. It ends with its answer, at the limit or at an
    /// interruption, whichever is first, and waits for no call it gave up.
    @MainActor
    private final class Proof {
        private var continuation: CheckedContinuation<Bool, Never>?
        private var tasks: [Task<Void, Never>] = []

        func wait(limit: TimeInterval, reason: String,
                  authenticate: @escaping (String) async throws -> Bool) async -> Bool {
            await withCheckedContinuation { continuation in
                self.continuation = continuation
                tasks = [
                    Task { @MainActor in
                        let answer = (try? await authenticate(reason)) == true
                        self.end(answer)
                    },
                    Task { @MainActor in
                        do { try await Task.sleep(for: .seconds(limit)) } catch { return }
                        self.end(false)
                    },
                ]
            }
        }

        func end(_ answer: Bool) {
            guard let continuation else { return }
            self.continuation = nil
            tasks.forEach { $0.cancel() }
            continuation.resume(returning: answer)
        }
    }

    /// Calls back on the main thread for each notification until stopped.
    private final class Watch: NSObject, @unchecked Sendable {
        private let center: NotificationCenter
        private let seen: @MainActor () -> Void

        @MainActor
        init(_ center: NotificationCenter, _ name: Notification.Name, seen: @escaping @MainActor () -> Void) {
            self.center = center
            self.seen = seen
            super.init()
            // An app in the background gets a distributed notification late
            // unless it asks for it at once, and a lock must not be late.
            if let distributed = center as? DistributedNotificationCenter {
                distributed.addObserver(self, selector: #selector(notified), name: name, object: nil,
                                        suspensionBehavior: .deliverImmediately)
            } else {
                center.addObserver(self, selector: #selector(notified), name: name, object: nil)
            }
        }

        func stop() { center.removeObserver(self) }

        @objc private func notified() {
            if Thread.isMainThread {
                MainActor.assumeIsolated { seen() }
            } else {
                DispatchQueue.main.async { MainActor.assumeIsolated { self.seen() } }
            }
        }
    }

    /// The lines of a card in one plain text view. A label stands at the left
    /// edge in bold and every line of its text is indented under it, so that
    /// text of an agent never stands where a label stands.
    private final class CardText: NSScrollView {
        private var seenEnd: (() -> Void)?
        private weak var cancel: NSButton?

        /// Return is Cancel's key, and a button has one only, so Escape is taken here.
        override func performKeyEquivalent(with event: NSEvent) -> Bool {
            guard event.keyCode == 53, let cancel else { return super.performKeyEquivalent(with: event) }
            cancel.performClick(nil)
            return true
        }

        init(_ lines: [PressCard.Line], cancel: NSButton, seenEnd: @escaping () -> Void) {
            self.cancel = cancel
            super.init(frame: NSRect(x: 0, y: 0, width: 440, height: 260))
            hasVerticalScroller = true
            let view = NSTextView(frame: NSRect(origin: .zero, size: contentSize))
            view.isEditable = false
            view.isRichText = false
            view.isAutomaticLinkDetectionEnabled = false
            view.isAutomaticDataDetectionEnabled = false
            view.isVerticallyResizable = true
            view.maxSize = NSSize(width: contentSize.width, height: .greatestFiniteMagnitude)
            view.autoresizingMask = .width
            view.textContainer?.widthTracksTextView = true
            view.setAccessibilityLabel("Card to confirm")

            let text = NSMutableAttributedString()
            func add(_ value: String, bold: Bool, first: CGFloat) {
                let style = NSMutableParagraphStyle()
                style.firstLineHeadIndent = first
                style.headIndent = 18
                // Right-to-left text would otherwise wrap to the left edge.
                style.baseWritingDirection = .leftToRight
                style.alignment = .left
                text.append(NSAttributedString(string: value + "\n", attributes: [
                    .font: bold ? NSFont.boldSystemFont(ofSize: 13) : NSFont.systemFont(ofSize: 13),
                    .foregroundColor: NSColor.textColor, .paragraphStyle: style,
                ]))
            }
            for line in lines {
                add(line.label.components(separatedBy: .newlines).joined(separator: " "), bold: true, first: 0)
                add(line.text, bold: false, first: 18)
            }
            view.textStorage?.setAttributedString(text)
            documentView = view
            // Lay out all of it now: an estimated height would look like the end.
            if let layout = view.layoutManager, let container = view.textContainer {
                layout.allowsNonContiguousLayout = false
                layout.ensureLayout(for: container)
            }
            view.sizeToFit()

            self.seenEnd = seenEnd
            contentView.postsBoundsChangedNotifications = true
            NotificationCenter.default.addObserver(self, selector: #selector(look),
                                                   name: NSView.boundsDidChangeNotification, object: contentView)
            look()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        @objc private func look() {
            guard let view = documentView, contentView.bounds.maxY >= view.frame.maxY - 1 else { return }
            seenEnd?()
            seenEnd = nil
        }
    }
}
