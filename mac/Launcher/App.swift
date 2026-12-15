import AppKit
import WebKit
import UserNotifications

@main
@MainActor
final class Luma: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private let bridge = TimerBridge()
    private let sharing = AssistIndicator()
    private let permissions = PermissionGuide()
    private let clipboard = ClipboardBridge()
    private let hotKey = HotKey()
    private var item: NSStatusItem!
    private var window: NSWindow!
    private var web: WKWebView!
    private var spinner: NSProgressIndicator!
    private var hub: Hub?
    private var retrying = false
    private var badgeTask: Task<Void, Never>?
    private var pending = 0
    private var showItem: NSMenuItem!
    private var hasKey = false

    private let routes = DashboardNavigation()

    static func main() {
        let app = NSApplication.shared
        let delegate = Luma()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = bridge
        configureWindow()
        configureMenus()
        start()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls.reversed() {
            guard let screen = DashboardNavigation.Screen(url: url) else { continue }
            show(.screen(screen))
            return
        }
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        permissions.refreshIfVisible()
        if let window, hub?.ready == true, DashboardNavigation.isDashboard(web?.url) {
            permissions.offerIfNeeded(on: window)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        routes.detach()
        sharing.clear()
        badgeTask?.cancel()
        clipboard.stop()
        hotKey.remove()
        hub?.stop()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        show()
        return true
    }

    private func configureMenus() {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.image = NSImage(systemSymbolName: "circle.inset.filled", accessibilityDescription: "Luma")
        item.button?.toolTip = "Luma"
        let statusMenu = NSMenu()
        item.button?.imagePosition = .imageLeading
        let shortcuts = hotKey.install()
        hasKey = shortcuts.toggle
        NotificationCenter.default.addObserver(self, selector: #selector(toggle(_:)),
                                               name: HotKey.pressed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(openHistory(_:)),
                                               name: HotKey.historyPressed, object: nil)
        showItem = statusMenu.addItem(withTitle: "Show Luma", action: #selector(openFromMenu), keyEquivalent: "")
        showItem.target = self
        updateBadge(0)
        statusMenu.addItem(.separator())

        @discardableResult
        func shortcut(_ title: String, symbol: String, action: Selector) -> NSMenuItem {
            let entry = statusMenu.addItem(withTitle: title, action: action, keyEquivalent: "")
            entry.target = self
            entry.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            entry.setAccessibilityLabel(title)
            return entry
        }
        let history = shortcut("Clipboard History", symbol: "doc.on.clipboard", action: #selector(openHistory(_:)))
        if shortcuts.history {
            history.keyEquivalent = "v"
            history.keyEquivalentModifierMask = [.option, .shift]
        }
        shortcut("Quick actions", symbol: "bolt", action: #selector(openActions))
        shortcut("Schedules", symbol: "calendar.badge.clock", action: #selector(openSchedules))
        shortcut("Mac permissions…", symbol: "hand.raised", action: #selector(openPermissions))
        statusMenu.addItem(.separator())
        statusMenu.addItem(withTitle: "Open web dashboard", action: #selector(openBrowser), keyEquivalent: "").target = self
        statusMenu.addItem(withTitle: "Reload dashboard", action: #selector(reload), keyEquivalent: "").target = self
        statusMenu.addItem(.separator())
        statusMenu.addItem(withTitle: "Quit Luma", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        sharing.install(in: web, menu: statusMenu)
        item.menu = statusMenu

        let menu = NSMenu()
        NSApp.mainMenu = menu
        let app = NSMenu(title: "Luma")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = app
        app.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        app.addItem(withTitle: "Quit Luma", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "Edit")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = edit
        for (name, key, selector) in [
            ("Undo", "z", "undo:"), ("Redo", "Z", "redo:"), ("Cut", "x", "cut:"),
            ("Copy", "c", "copy:"), ("Paste", "v", "paste:"), ("Select All", "a", "selectAll:")
        ] {
            edit.addItem(withTitle: name, action: NSSelectorFromString(selector), keyEquivalent: key)
        }
    }

    private func configureWindow() {
        let frame = NSRect(x: 0, y: 0, width: 1160, height: 800)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Luma"
        window.contentMinSize = NSSize(width: 780, height: 600)
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenPrimary]
        window.center()
        window.setFrameAutosaveName("LumaDashboard")
        web = Dashboard.webView(frame: frame, timers: bridge, clipboard: clipboard)
        web.navigationDelegate = self
        web.uiDelegate = self
        window.contentView = web
        spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.isDisplayedWhenStopped = false
        web.addSubview(spinner)
        NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: web.centerXAnchor),
                                     spinner.centerYAnchor.constraint(equalTo: web.centerYAnchor)])
    }

    @objc private func openHistory(_ sender: Any?) { show(.history) }
    @objc private func openActions() { show(.actions) }
    @objc private func openSchedules() { show(.schedules) }
    @objc private func openPermissions() { permissions.open() }

    private func show(_ destination: DashboardNavigation.Destination? = nil) {
        if let destination { routes.request(destination) }
        // Launch Services may deliver the first request before applicationDidFinishLaunching.
        guard let window else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        window.makeFirstResponder(web)
        if destination == nil, hub?.ready == true {
            web.evaluateJavaScript("window.dispatchEvent(new Event('lumaFocus'))")
        }
    }

    private func updateBadge(_ count: Int) {
        pending = count
        item.button?.title = count == 0 ? "" : " \(count)"
        let action = count == 0 ? "Show Luma" : (count == 1 ? "Review 1 request" : "Review \(count) requests")
        item.button?.toolTip = count == 0 ? "Luma" : "Luma · " + action
        item.button?.setAccessibilityLabel(item.button?.toolTip)
        showItem.title = action + (hasKey && count == 0 ? "     ⌥Space" : "")
    }

    private func watchApprovals(_ hub: Hub) {
        badgeTask?.cancel()
        badgeTask = Task { @MainActor in
            while !Task.isCancelled, hub.ready {
                let revision = sharing.revision
                if let status = try? await hub.status(), !Task.isCancelled {
                    if status.pending != pending { updateBadge(status.pending) }
                    // Never overwrite a newer, immediate update from the dashboard.
                    if sharing.revision == revision { sharing.update(status.sharing) }
                }
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
    }

    @objc private func openFromMenu() {
        show(pending > 0 ? .review : nil)
    }

    @objc private func toggle(_ notification: Notification) {
        if window.isKeyWindow { window.orderOut(nil) } else { show() }
    }

    private func start() {
        guard !retrying else { return }
        retrying = true
        show()
        spinner.startAnimation(nil)
        let next = Hub()
        hub = next
        clipboard.media.hub = next
        sharing.hub = next
        next.stopped = { [weak self] in self?.problem("The local hub stopped unexpectedly.") }
        Task { @MainActor in
            do {
                try await next.start()
                retrying = false
                watchApprovals(next)
                reload()
            } catch {
                retrying = false
                next.stop()
                problem(error.localizedDescription)
            }
        }
    }

    @objc private func openBrowser() {
        guard let hub, hub.ready else { return }
        NSWorkspace.shared.open(hub.dashboard)
    }

    @objc private func reload() {
        guard let hub, hub.ready else { return }
        routes.detach()
        web.load(URLRequest(url: hub.dashboard, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func problem(_ message: String) {
        guard window.attachedSheet == nil else { return }
        clipboard.stop()
        if hub?.ready != true {
            routes.detach()
            sharing.clear()
            badgeTask?.cancel()
            updateBadge(0)
        }
        spinner.stopAnimation(nil)
        show()
        let alert = NSAlert()
        alert.messageText = "Luma couldn’t connect"
        alert.informativeText = message
        alert.addButton(withTitle: "Retry")
        alert.addButton(withTitle: "Quit")
        alert.beginSheetModal(for: window) { [weak self] result in
            guard result == .alertFirstButtonReturn else { NSApp.terminate(nil); return }
            if self?.hub?.ready == true { self?.reload() } else { self?.start() }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let request=navigationAction.request.url, LocalServer.owns(request), request.path=="/install" {
            NSWorkspace.shared.open(LocalServer.origin.appendingPathComponent("install"))
            decisionHandler(.cancel)
            return
        }
        guard hub?.ready == true, navigationAction.targetFrame?.isMainFrame == true,
              LocalServer.owns(navigationAction.request.url) else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        routes.detach()
        clipboard.stop()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        spinner.stopAnimation(nil)
        if hub?.ready == true {
            routes.attach(webView)
            if DashboardNavigation.isDashboard(webView.url) { permissions.offerIfNeeded(on: window) }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        problem("Check that the dashboard was included in this build.")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reload() }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard frame.isMainFrame, LocalServer.owns(frame.request.url) else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { result in
            completionHandler(result == .alertFirstButtonReturn)
        }
    }
}
