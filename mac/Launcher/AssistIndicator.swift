import AppKit
import Carbon.HIToolbox
import WebKit

// A wake or unlock is not permission to resume. Require a clean native poll
// after all interruptions end, and never acknowledge the interrupted ID again.
struct AssistPresence {
    enum Reason { case protection, console, sleep, display }
    enum Decision { case idle, show, stop }
    private var away = Set<Reason>()
    private(set) var needsIdle = false
    private(set) var trusted: String?
    private var retired: String?

    mutating func interrupt(_ reason: Reason? = nil) {
        if let reason { away.insert(reason) }
        if let trusted { retired = trusted }
        trusted = nil
        needsIdle = true
    }
    mutating func returned(_ reason: Reason) {
        away.remove(reason)
        interrupt()
    }
    mutating func observe(sharing: Bool, session: String?, available: Bool) -> Decision {
        if !available || !away.isEmpty { interrupt() }
        if session == nil && !sharing {
            needsIdle = !available || !away.isEmpty
            trusted = nil
            return .idle
        }
        if needsIdle || (session != nil && session == retired) {
            if let session { retired = session }
            needsIdle = true
            return .stop
        }
        trusted = session
        return .show
    }
}

/// The dashboard can mirror an approved session, never approve a trusted
/// pairing. Only the native host can attest to an exposed Stop Sharing button.
@MainActor
final class AssistIndicator: NSObject, WKScriptMessageHandler {
    weak var hub: Hub?
    private(set) var revision = 0
    private weak var dashboard: WKWebView?
    private var stopTask: Task<Void, Never>?
    private var panel: NSPanel?
    private var requestPanel: NSPanel?
    var onReview: (() -> Void)?
    private var presence = AssistPresence()
    private let menuItem = NSMenuItem(title: "Stop Sharing", action: nil, keyEquivalent: "")
    var active: Bool { !menuItem.isHidden }
    private var available: Bool { Self.consoleAvailable }
    static var consoleAvailable: Bool {
        guard NSApp.isProtectedDataAvailable, !IsSecureEventInputEnabled(),
              CGDisplayIsActive(CGMainDisplayID()) != 0,
              let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return session[kCGSessionOnConsoleKey] as? Bool == true &&
            session[kCGSessionLoginDoneKey] as? Bool == true &&
            (session[kCGSessionUserIDKey] as? NSNumber)?.uint32Value == getuid()
    }
    private var visibleStop: Bool {
        guard let panel, active, stopTask == nil, panel.isVisible,
              panel.occlusionState.contains(.visible), let screen = NSScreen.screens.first else { return false }
        return screen.frame.contains(panel.frame)
    }
    var onStart: (() -> Void)?

    func install(in web: WKWebView, menu: NSMenu) {
        dashboard = web
        web.configuration.userContentController.add(self, name: "lumaAssist")
        menuItem.target = self
        menuItem.action = #selector(stop)
        menuItem.isHidden = true
        menuItem.image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(paletteColors: [.systemRed]))
        menuItem.attributedTitle = NSAttributedString(string: "Stop Sharing", attributes: [.foregroundColor: NSColor.systemRed])
        menu.insertItem(menuItem, at: 0)
        // Protected-data availability is one signal, not a lock-state API.
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification,
                     NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification,
                     NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            workspace.addObserver(self, selector: #selector(presenceChanged(_:)), name: name, object: nil)
        }
        for name in [Notification.Name.NSApplicationProtectedDataWillBecomeUnavailable,
                     Notification.Name.NSApplicationProtectedDataDidBecomeAvailable] {
            NotificationCenter.default.addObserver(self, selector: #selector(presenceChanged(_:)), name: name, object: nil)
        }
    }

    @objc private func presenceChanged(_ notification: Notification) {
        switch notification.name {
        case NSWorkspace.willSleepNotification: presence.interrupt(.sleep)
        case NSWorkspace.didWakeNotification: presence.returned(.sleep)
        case NSWorkspace.screensDidSleepNotification: presence.interrupt(.display)
        case NSWorkspace.screensDidWakeNotification: presence.returned(.display)
        case NSWorkspace.sessionDidResignActiveNotification: presence.interrupt(.console)
        case NSWorkspace.sessionDidBecomeActiveNotification: presence.returned(.console)
        case .NSApplicationProtectedDataWillBecomeUnavailable: presence.interrupt(.protection)
        case .NSApplicationProtectedDataDidBecomeAvailable: presence.returned(.protection)
        default: return
        }
        revision += 1
        dismissRequest()
        if active { endSharing() }
    }

    @objc private func visibilityChanged(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, window === panel else { return }
        if !visibleStop || !available { endSharing() }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaAssist", message.frameInfo.isMainFrame, hub?.ready == true,
              let view = message.webView, view === dashboard,
              DashboardNavigation.isDashboard(view.url), !LocalServer.linked(view.url),
              LocalServer.owns(message.frameInfo.request.url), !LocalServer.linked(message.frameInfo.request.url),
              let body = message.body as? [String: Bool], let active = body["active"] else { return }
        guard stopTask == nil, presence.trusted == nil else { return }
        revision += 1
        if active {
            guard !presence.needsIdle, available else { endSharing(); return }
            show()
        } else if self.active { clear() }
    }

    func observe(_ status: Hub.Status?) async {
        guard stopTask == nil, let hub, hub.ready else { return }
        guard let status else {
            dismissRequest()
            if active { endSharing() }
            return
        }
        let session = status.setup.trustedSession
        let usable = available
        switch presence.observe(sharing: status.sharing, session: session, available: usable) {
        case .idle:
            if active { clear() }
            if !presence.needsIdle, status.setup.screenRequest != nil {
                showRequest()
            } else { dismissRequest() }
        case .stop:
            endSharing()
        case .show:
            show()
            // AppKit can publish the initial occlusion state on the next run
            // loop. Never acknowledge a panel until it is actually visible.
            let before = revision
            if !visibleStop { try? await Task.sleep(nanoseconds: 180_000_000) }
            guard !Task.isCancelled, self.hub === hub, revision == before, stopTask == nil else { return }
            guard available, visibleStop else { endSharing(); return }
            guard let session else { return }
            do { try await hub.acknowledgeIndicator(session) }
            catch {
                if self.hub === hub, revision == before { endSharing() }
            }
        }
    }

    // A request can arrive while WebKit is hidden or its timers are paused.
    // Keep a local Review button visible until this request is resolved. A
    // click opens the current consent form, never a grant or an input channel.
    private func showRequest() {
        guard let area = NSScreen.screens.first?.visibleFrame else { return }
        let frame = NSRect(x: area.maxX - 264, y: area.maxY - 62, width: 244, height: 44)
        if let requestPanel {
            if requestPanel.frame != frame { requestPanel.setFrame(frame, display: true) }
            if !requestPanel.isVisible { requestPanel.orderFrontRegardless() }
            return
        }
        let notice = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                             backing: .buffered, defer: false)
        notice.title = "Luma screen request"
        notice.isReleasedWhenClosed = false
        notice.hidesOnDeactivate = false
        notice.canHide = false
        notice.isOpaque = false
        notice.backgroundColor = .clear
        notice.level = .floating
        notice.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let review = NSButton(title: "Review screen request", target: self, action: #selector(reviewRequest))
        review.image = NSImage(systemSymbolName: "rectangle.on.rectangle", accessibilityDescription: nil)
        review.imagePosition = .imageLeading
        review.isBordered = false
        review.wantsLayer = true
        review.layer?.backgroundColor = NSColor(srgbRed: 0.05, green: 0.36, blue: 0.31, alpha: 1).cgColor
        review.layer?.cornerRadius = 20
        review.contentTintColor = .white
        review.attributedTitle = NSAttributedString(string: " Review screen request", attributes: [
            .foregroundColor: NSColor.white, .font: NSFont.systemFont(ofSize: 14, weight: .semibold)
        ])
        review.setAccessibilityLabel("Review a screen control request in Luma")
        review.frame = NSRect(origin: .zero, size: frame.size)
        notice.contentView = review
        notice.orderFrontRegardless()
        requestPanel = notice
    }

    @objc private func reviewRequest() {
        guard requestPanel != nil, !active, available, !presence.needsIdle else { return }
        onReview?()
    }

    private func dismissRequest() {
        requestPanel?.orderOut(nil)
        requestPanel = nil
    }

    private func show() {
        dismissRequest()
        guard panel == nil else { return }
        if !active { onStart?() }
        menuItem.isHidden = false
        guard let area = NSScreen.screens.first?.visibleFrame else { return }
        let frame = NSRect(x: area.maxX - 181, y: area.maxY - 56, width: 161, height: 38)
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.canHide = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.title = "Luma screen sharing"
        let button = NSButton(title: "Stop Sharing", target: self, action: #selector(stop))
        button.isBordered = false
        button.wantsLayer = true
        button.layer?.backgroundColor = NSColor(srgbRed: 0.76, green: 0.10, blue: 0.17, alpha: 1).cgColor
        button.layer?.cornerRadius = 19
        button.image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: nil)
        button.imagePosition = .imageLeading
        button.contentTintColor = .white
        button.attributedTitle = NSAttributedString(string: " Stop Sharing", attributes: [
            .foregroundColor: NSColor.white, .font: NSFont.systemFont(ofSize: 14, weight: .semibold)
        ])
        button.setAccessibilityLabel("Stop sharing this Mac’s screen and controls")
        button.toolTip = "End the Luma assistance session now"
        button.frame = NSRect(origin: .zero, size: frame.size)
        panel.contentView = button
        panel.orderFrontRegardless()
        self.panel = panel
        NotificationCenter.default.addObserver(self, selector: #selector(visibilityChanged(_:)),
                                               name: NSWindow.didChangeOcclusionStateNotification, object: panel)
    }

    func clear() {
        dismissRequest()
        revision += 1
        stopTask?.cancel()
        stopTask = nil
        menuItem.isHidden = true
        if let panel {
            NotificationCenter.default.removeObserver(self, name: NSWindow.didChangeOcclusionStateNotification, object: panel)
        }
        panel?.orderOut(nil)
        panel = nil
    }

    @objc private func stop() {
        if active { endSharing(interactive: true) }
    }

    private func endSharing(interactive: Bool = false) {
        guard stopTask == nil else { return }
        revision += 1
        presence.interrupt()
        guard let hub, hub.ready else { clear(); return }
        if interactive, let dashboard, DashboardNavigation.isDashboard(dashboard.url), !LocalServer.linked(dashboard.url) {
            dashboard.evaluateJavaScript("window.dispatchEvent(new Event('lumaStopAssist'))")
        }
        // Stop immediately, even when WebKit is asleep. A web status change
        // cannot cancel this request. No alert may block a locked screen.
        stopTask = Task { @MainActor [weak self] in
            do {
                guard hub.ready else { self?.clear(); return }
                var request = hub.localRequest("assist")
                request.httpMethod = "POST"
                request.timeoutInterval = 4
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = Data(#"{"op":"stop"}"#.utf8)
                let config = URLSessionConfiguration.ephemeral
                config.connectionProxyDictionary = [:]
                let client = URLSession(configuration: config)
                defer { client.invalidateAndCancel() }
                let (_, response) = try await client.data(for: request)
                guard !Task.isCancelled else { return }
                guard let http = response as? HTTPURLResponse, http.url == request.url,
                      (200...299).contains(http.statusCode) else { throw URLError(.badServerResponse) }
                self?.clear()
            } catch {
                guard !Task.isCancelled, let self else { return }
                self.stopTask = nil
                guard interactive, self.available else { return }
                let alert = NSAlert()
                alert.messageText = "Luma couldn’t confirm that sharing stopped"
                alert.informativeText = "Quit Luma to close all connections, or try stopping again."
                alert.addButton(withTitle: "Quit Luma")
                alert.addButton(withTitle: "Try Again")
                if alert.runModal() == .alertFirstButtonReturn { NSApp.terminate(nil) }
                else { self.stop() }
            }
        }
    }
}
