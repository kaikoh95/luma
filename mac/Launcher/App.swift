import AppKit
import WebKit
import UserNotifications
import UniformTypeIdentifiers

// Open sign-in, release pages, Help and reviewed handoffs in the default
// browser. Never navigate the dashboard web view there.
private enum DashboardLink {
    static let guide = URL(string: "https://github.com/kaikoh95/luma/blob/main/docs/self-hosting.md")!
    static let support = URL(string: "https://buymeacoffee.com/kaikoh")!

    static func accepts(_ url: URL) -> Bool {
        let raw = url.absoluteString
        if let part = url.fragment, raw.hasPrefix("https://luma.kaikoh.io/workspace#") {
            if part.hasPrefix("device=") {
                return part.range(of: #"^device=[a-f0-9]{64}$"#, options: .regularExpression) != nil
            }
            guard part.hasPrefix("pair="), raw.utf8.count <= 768,
                  let invitation = String(part.dropFirst(5)).removingPercentEncoding,
                  let info = URLComponents(string: invitation), info.scheme == "luma", info.host == "pair",
                  info.user == nil, info.password == nil, info.port == nil, info.path.isEmpty, info.fragment == nil,
                  let items = info.queryItems, items.count == 3 else { return false }
            return items.contains { $0.name == "url" && $0.value == "https://luma.kaikoh.io" } &&
                items.contains { $0.name == "pin" && $0.value?.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil } &&
                items.contains { $0.name == "code" && $0.value?.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil }
        }
        guard raw.utf8.count <= 495, url.scheme == "https", url.port == nil, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, let host = url.host, host.utf8.count <= 253,
              raw.hasPrefix("https://\(host)/"),
              host.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#, options: .regularExpression) != nil,
              host.range(of: #"(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$"#, options: .regularExpression) == nil,
              let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath,
              !path.contains("//") else { return false }
        return path.split(separator: "/").allSatisfy { component in
            guard let text = component.removingPercentEncoding?.precomposedStringWithCompatibilityMapping else { return false }
            return text != "." && text != ".." && text.range(of: #"[^\p{L}\p{N}\p{M}._~()! '-]"#, options: .regularExpression) == nil
        }
    }

    // A linkActivated navigation alone can also be produced by a script.
    // Record a single short-lived, trusted click in an isolated content world.
    static let gesture = """
        (() => {
            let pending
            const valid = link => {
                if (!link?.isConnected || document.hidden || !document.hasFocus() || !link.getClientRects().length ||
                    link.target !== '_blank' || link.rel !== 'noopener noreferrer') return false
                if (link.matches('main[data-page="chat"] #agent-handoff #handoff-site > a#handoff-open-site[href]')) return true
                if (link.matches('dialog#dialog[open] #modal .modal-body a#workspace-signin[href]'))
                    return link.href.split('#')[0] === 'https://luma.kaikoh.io/workspace' && (!link.hash || /^#(device=|pair=)/.test(link.hash))
                if (link.matches('dialog#dialog[open] #modal .modal-body a#link-release[href]')) {
                    const prefix = 'https://github.com/kaikoh95/luma/releases/tag/v'
                    return link.href.startsWith(prefix) && /^[0-9]+[.][0-9]+[.][0-9]+$/.test(link.href.slice(prefix.length))
                }
                if (!link.matches('dialog#dialog[open] #modal .modal-body > footer.settings-help > a[href]')) return false
                return (link.id === 'self-hosting-guide' && link.href === '\(guide.absoluteString)') ||
                    (link.id === 'support-luma' && link.href === '\(support.absoluteString)')
            }
            document.addEventListener('click', event => {
                pending = null
                if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return
                const link = event.target.closest?.('a[href]')
                if (!valid(link)) return
                const click = pending = {node: new WeakRef(link), href: link.href, until: performance.now() + 2500}
                setTimeout(() => { if (pending === click) pending = null }, 2500)
            })
            globalThis.takeDashboardLink = url => {
                const click = pending, link = click?.node.deref()
                pending = null
                return valid(link) && click.href === url && link.href === url && performance.now() <= click.until
            }
        })()
        """
}

@main
@MainActor
final class Luma: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private let bridge = TimerBridge()
    private let sharing = AssistIndicator()
    private let audio = NoteAudio()
    private let voice = VoiceCall()
    private let agentWindow = AgentWindow()
    private let appTask = LocalAppTask()
    private let handoffWorld = WKContentWorld.world(name: "LumaBrowserLink")
    private let transcriber = NoteTranscriber()
    private var meeting: MeetingControl?
    private let permissions = PermissionGuide()
    private let clipboard = ClipboardBridge()
    private let hotKey = HotKey()
    private var item: NSStatusItem!
    private var window: NSWindow!
    private var web: WKWebView!
    private var spinner: NSProgressIndicator!
    private var hub: Hub?
    private var retrying = false
    private var checkingReload = false
    private var badgeTask: Task<Void, Never>?
    private var pending = 0
    private var showItem: NSMenuItem!
    private var recordingItem: NSMenuItem!
    private var hasKey = false
    private static let awakeKey = "keepMacAwakeDuringAgentWork"
    private let activity = AgentActivity(enabled: UserDefaults.standard.bool(forKey: Luma.awakeKey)) { options, reason in
        let process = ProcessInfo.processInfo
        let token = process.beginActivity(options: options, reason: reason)
        return { process.endActivity(token) }
    }
    private var workItem: NSMenuItem!
    private var awakeItem: NSMenuItem!
    private var sharingAwakeItem: NSMenuItem!
    private static let sharingAwakeKey = "keepMacAwakeDuringScreenSharing"
    private var displayReadyItem: NSMenuItem!
    private var checkingDisplayPreference = false
    private static let displayReadyKey = "keepDisplayReadyDuringScreenSharing"

    private let routes = DashboardNavigation()
    #if LUMA_VIRTUAL_DISPLAY
    private let virtualDisplay = VirtualMonitorMenu()
    #endif
    private weak var importPanel: NSOpenPanel?

    static func main() {
        let app = NSApplication.shared
        if Desktop.activateExisting() { return }
        let delegate = Luma()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = bridge
        configureWindow()
        configureMenus()
        permissions.navigate = { [weak self] destination in
            self?.showCoordinator(destination)
        }
        permissions.notificationAccessChanged = { [weak self] in self?.bridge.refresh() }
        bridge.offerAlerts = { [weak self] in
            guard let self, self.hub?.ready == true else { return }
            self.permissions.offerAlerts(on: self.window)
        }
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
        // Command-Tab can activate an app that has no visible windows.
        if let window, (!window.isVisible || window.isMiniaturized),
           !permissions.isVisible, NSApp.modalWindow == nil { show() }
        permissions.refreshIfVisible()
        bridge.refresh()
        if let window, hub?.ready == true, DashboardNavigation.isDashboard(web?.url) {
            permissions.offerIfNeeded(on: window)
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        meeting?.finishBeforeQuit() == true ? .terminateLater : .terminateNow
    }

    func applicationWillTerminate(_ notification: Notification) {
        appTask.stop()
        agentWindow.restore()
        voice.stop()
        meeting?.stop()
        transcriber.cancel()
        audio.stop()
        routes.detach()
        sharing.clear()
        stopWatching()
        clipboard.stop()
        hotKey.remove()
        hub?.stop()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if openingFromMenu { return false }
        show()
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldOpenUntitledFile(_ sender: NSApplication) -> Bool { false }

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
        NotificationCenter.default.addObserver(self, selector:#selector(openConductor(_:)),
                                               name:HotKey.conductorPressed, object:nil)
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
        recordingItem = shortcut("Notes microphone in use · Show Notes", symbol: "mic.fill", action: #selector(openDashboard))
        recordingItem.isHidden = true
        audio.onChange = { [weak self] in
            guard let self else { return }
            if self.audio.active { self.meeting?.stop() }
            self.recordingItem.isHidden = !self.audio.active
            self.item.button?.image = self.audio.active
                ? NSImage(systemSymbolName: "mic.fill", accessibilityDescription: "Notes microphone in use")?
                    .withSymbolConfiguration(.init(paletteColors: [.systemRed]))
                : NSImage(systemSymbolName: "circle.inset.filled", accessibilityDescription: "Luma")
            self.updateBadge(self.pending)
        }
        let chats = shortcut("All Chats", symbol: "bubble.left.and.bubble.right", action: #selector(openChats))
        chats.keyEquivalent = "1"
        let history = shortcut("Clipboard History", symbol: "doc.on.clipboard", action: #selector(openHistory(_:)))
        if shortcuts.history {
            history.keyEquivalent = "v"
            history.keyEquivalentModifierMask = [.option, .shift]
        }
        let schedules = shortcut("Schedules", symbol: "calendar.badge.clock", action: #selector(openSchedules))
        schedules.keyEquivalent = "4"
        #if compiler(>=6.0)
        if #available(macOS 15, *) {
            statusMenu.addItem(.separator())
            shortcut("Record Meeting or Screen…", symbol: "record.circle", action: #selector(openMeeting))
        }
        #endif
        workItem = shortcut(activity.summary, symbol: "chart.bar", action: #selector(openWork))
        workItem.toolTip = "Open the dashboard to review work in progress"
        statusMenu.addItem(.separator())
        statusMenu.addItem(withTitle: "Quit Luma", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        sharing.install(in: web, menu: statusMenu)
        sharing.onReview = { [weak self] in self?.showCoordinator(.review) }
        item.menu = statusMenu

        let menu = NSMenu()
        NSApp.mainMenu = menu
        func submenu(_ name: String) -> NSMenu {
            let sub = NSMenu(title: name)
            menu.addItem(withTitle: name, action: nil, keyEquivalent: "").submenu = sub
            return sub
        }
        let app = submenu("Luma")
        app.addItem(withTitle: "About Luma", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Settings…", action: #selector(openSettings), keyEquivalent: ",").target = self
        app.addItem(withTitle: "Mac permissions…", action: #selector(openPermissions), keyEquivalent: "").target = self
        installAwakeOption(in: app)
        #if LUMA_VIRTUAL_DISPLAY
        virtualDisplay.install(in:app) { [weak self] in
            guard let self, let controller = self.hub, controller.ready, !self.sharing.active,
                  !self.appTask.active, !self.audio.active, self.meeting?.clock.active != true,
                  let state = try? await controller.status(), self.hub === controller,
                  !self.sharing.active, !self.appTask.active, !self.audio.active,
                  self.meeting?.clock.active != true else { return false }
            return VirtualMonitorMenu.canChange(sharing:state.sharing, trusted:state.setup.trustedSession,
                request:state.setup.screenRequest, unlocked:NSApp.isProtectedDataAvailable && ShareDisplay.currentConsole)
        }
        #endif
        activity.changed = { [weak self] in self?.updateWorkMenu() }
        updateWorkMenu()
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Luma", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
            .keyEquivalentModifierMask = [.command, .option]
        app.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Quit Luma", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = submenu("File")
        #if compiler(>=6.0)
        if #available(macOS 15, *) {
            meeting = MeetingRecorder(menu: statusMenu, canUse: { [weak self] in
                guard let self else { return false }
                return !self.sharing.active && !self.audio.active && !self.appTask.active
            }, transcribe: { [weak self] url in
                guard let self, !self.sharing.active, !self.audio.active else { return }
                self.show()
                self.transcriber.open(from: self.window, recording: url)
            })
            sharing.onStart = { [weak self] in self?.meeting?.stop() }
        }
        #endif
        file.addItem(withTitle: "Show Luma", action: #selector(openDashboard), keyEquivalent: "").target = self
        file.addItem(withTitle: "Open Web Dashboard", action: #selector(openBrowser), keyEquivalent: "").target = self
        #if compiler(>=6.0)
        if #available(macOS 26, *) {
            file.addItem(withTitle: "Transcribe Recording…", action: #selector(transcribeNote), keyEquivalent: "").target = self
        }
        #endif
        file.addItem(.separator())
        file.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = submenu("Edit")
        for (name, key, selector) in [
            ("Undo", "z", "undo:"), ("Redo", "Z", "redo:"), ("Cut", "x", "cut:"),
            ("Copy", "c", "copy:"), ("Paste", "v", "paste:"), ("Select All", "a", "selectAll:")
        ] {
            edit.addItem(withTitle: name, action: NSSelectorFromString(selector), keyEquivalent: key)
        }
        let view = submenu("View")
        for shortcut in DashboardNavigation.sidebar {
            let page = shortcut.page
            let item = view.addItem(withTitle: shortcut.title, action: #selector(openSidebar(_:)), keyEquivalent: shortcut.key)
            item.keyEquivalentModifierMask = shortcut.modifiers
            item.target = self
            item.representedObject = page.rawValue
            // Status-item key equivalents only work while that menu is open.
            // Keep the application shortcut without duplicating the command in View.
            if page == .chats || page == .schedules {
                item.isHidden = true
                item.allowsKeyEquivalentWhenHidden = true
            }
        }
        view.addItem(.separator())
        let conductor = view.addItem(withTitle:"Show Luma Agent", action:#selector(openConductor(_:)), keyEquivalent:"l")
        conductor.keyEquivalentModifierMask = [.command,.shift]
        conductor.target = self
        let restore = view.addItem(withTitle:"Restore Full Window", action:#selector(restoreWindow), keyEquivalent:"")
        restore.target = self
        restore.isHidden = true
        agentWindow.changed = { [weak restore] pinned in restore?.isHidden = !pinned }
        view.addItem(withTitle: "Explore Agent tools…", action: #selector(openAgent), keyEquivalent: "").target = self
        view.addItem(.separator())
        view.addItem(withTitle: "Reload Luma", action: #selector(reloadPage), keyEquivalent: "r").target = self
        let windows = submenu("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windows.addItem(.separator())
        windows.addItem(withTitle: "Bring All to Front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows
        let help = submenu("Help")
        NSApp.helpMenu = help
        let guide = help.addItem(withTitle: "Privacy & Self-Hosting", action: #selector(openGuide), keyEquivalent: "")
        guide.target = self
        guide.image = NSImage(systemSymbolName: "book", accessibilityDescription: nil)
        guide.toolTip = "Open the guide on GitHub in your browser"
        let support = help.addItem(withTitle: "Buy Me a Coffee", action: #selector(openSupport), keyEquivalent: "")
        support.target = self
        support.image = NSImage(systemSymbolName: "cup.and.saucer", accessibilityDescription: nil)
        support.toolTip = "Optional support for Luma. Opens Buy Me a Coffee in your browser."
    }

    private func configureWindow() {
        let frame = NSRect(x: 0, y: 0, width: 1160, height: 800)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Luma"
        window.contentMinSize = NSSize(width: 780, height: 600)
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenPrimary]
        window.center()
        window.setFrameAutosaveName("LumaDashboard")
        permissions.attach(to: window)
        web = Dashboard.webView(frame: frame, timers: bridge, clipboard: clipboard)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.configuration.userContentController.addUserScript(WKUserScript(source: DashboardLink.gesture,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: handoffWorld))
        web.configuration.userContentController.addUserScript(WKUserScript(source: WorkPreviewPicker.gesture,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: WorkPreviewPicker.world))
        _ = ProjectFolderPicker(in: web) { [weak self] view, frame in
            guard let self, self.importPanel == nil, self.canUseLocalDocument(view, from: frame) else { return nil }
            let panel = NSOpenPanel()
            panel.title = "Choose a Git project"
            panel.message = "Choose the repository folder on this Mac. Review the path in Luma before allowing history access."
            panel.prompt = "Choose folder"
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = false
            panel.allowsMultipleSelection = false
            panel.resolvesAliases = false
            self.importPanel = panel
            let response = await panel.beginSheetModal(for: self.window)
            guard self.importPanel === panel else { return nil }
            self.importPanel = nil
            guard response == .OK, self.canUseLocalDocument(view, from: frame),
                  let url = panel.url, ProjectFolderPicker.isLocalFolder(url) else { return nil }
            return url.path
        }
        #if compiler(>=6.0)
        audio.openMeeting = { [weak self] in self?.meeting?.openSetup() }
        #endif
        audio.install(in: web, window: window)
        voice.install(in: web, window: window)
        agentWindow.install(in: web, window: window)
        appTask.install(in: web, window: window)
        appTask.available = { [weak self] in
            guard let self else { return false }
            return !self.sharing.active && !self.audio.active && !self.voice.active && self.meeting?.clock.active != true
        }
        NotificationCenter.default.addObserver(self, selector: #selector(cancelTranscription(_:)),
            name: NSWindow.willCloseNotification, object: window)
        let entry = PermissionEntry { [weak self] fullControl in
            guard let self, self.hub?.ready == true else { return }
            self.permissions.open(fullControl: fullControl)
        }
        web.configuration.userContentController.add(entry, name: "lumaPermissions")
        window.contentView = web
        spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.isDisplayedWhenStopped = false
        web.addSubview(spinner)
        NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: web.centerXAnchor),
                                     spinner.centerYAnchor.constraint(equalTo: web.centerYAnchor)])
    }

    // AppKit can restore the previous application when a status menu closes.
    // Defer activation until tracking ends and only then present a sheet or route.
    private enum MenuRequest { case show, clipboard, schedules, record, screen(DashboardNavigation.Screen) }
    private var pendingMenu: MenuRequest?
    private var openingFromMenu = false
    private func fromStatus(_ request: MenuRequest) {
        pendingMenu = request
        guard !openingFromMenu else { return }
        openingFromMenu = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            // Under cooperative activation the menu can dismiss and unhide
            // our window without transferring focus. Ask Launch Services to
            // reopen this exact running bundle, just like its Dock icon.
            if !NSApp.isActive || NSApp.isHidden || !window.isKeyWindow {
                let config = NSWorkspace.OpenConfiguration()
                config.activates = true
                config.createsNewApplicationInstance = false
                _ = try? await NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: config)
            }
            openingFromMenu = false
            guard let action = pendingMenu else { return }
            pendingMenu = nil
            presentFromMenu(action)
        }
    }

    private func presentFromMenu(_ request: MenuRequest) {
        if let modal = NSApp.modalWindow {
            NSApp.activate()
            modal.makeKeyAndOrderFront(nil)
            return
        }
        switch request {
        case .show: show(pending > 0 ? .review : nil)
        case .clipboard: show(.history)
        case .schedules: show(.schedules)
        case .screen(let screen): showCoordinator(.screen(screen))
        case .record:
            show()
            guard window.attachedSheet == nil else { return }
            meeting?.openSetup()
        }
    }

    @objc private func openChats() { fromStatus(.screen(.chats)) }
    @objc private func openHistory(_ sender: Any?) { fromStatus(.clipboard) }
    @objc private func openSchedules() { fromStatus(.schedules) }
    @objc private func openMeeting() { fromStatus(.record) }
    @objc private func openSidebar(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String,
              let shortcut = DashboardNavigation.sidebar.first(where: { $0.page.rawValue == name }) else { return }
        if let window, window.isKeyWindow, let web, DashboardNavigation.isDashboard(web.url), !LocalServer.linked(web.url) {
            web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('lumaSidebar',{detail:'\(shortcut.detail)'}))")
        } else if NSApp.keyWindow == nil {
            showCoordinator(.screen(shortcut.page))
        }
    }
    @objc private func openPermissions() { permissions.open() }
    @objc private func openDashboard() { show() }
    @objc private func cancelTranscription(_ notification: Notification) { transcriber.cancel() }
    @objc private func transcribeNote() {
        show()
        guard window.attachedSheet == nil else { return }
        if audio.active { NSSound.beep(); return }
        transcriber.open(from: window)
    }
    @objc private func openSettings() { showCoordinator(.screen(.settings)) }
    @objc private func openGuide() { NSWorkspace.shared.open(DashboardLink.guide) }
    @objc private func openSupport() { NSWorkspace.shared.open(DashboardLink.support) }
    @objc private func openConductor(_ sender:Any?) { showCoordinator(.conductor) }
    @objc private func restoreWindow() { agentWindow.restore() }
    @objc private func openAgent() { showCoordinator(.agentSetup) }
    @objc private func openWork() { fromStatus(.screen(.activity)) }

    private func installAwakeOption(in menu: NSMenu) {
        let entry = menu.addItem(withTitle: "Keep Mac awake during Agent work", action: #selector(toggleAwake), keyEquivalent: "")
        entry.target = self
        let help = "Temporarily prevents idle sleep while tasks run. May use more power. Display sleep and screen lock stay unchanged."
        entry.toolTip = help
        entry.setAccessibilityHelp(help)
        if #unavailable(macOS 14.4) {
            menu.addItem(withTitle: "Idle sleep only · May use more power", action: nil, keyEquivalent: "")
        }
        awakeItem = entry
        let screen = menu.addItem(withTitle:"Keep Mac awake during screen sharing",
                                  action:#selector(toggleSharingAwake),keyEquivalent:"")
        screen.target = self
        let message = "Pause idle system sleep only while sharing an active desktop. Display sleep and screen lock still end sharing. May use more power."
        screen.toolTip = message
        screen.setAccessibilityHelp(message)
        sharingAwakeItem = screen
        sharing.power.changed = { [weak self] in self?.updateSharingPower() }
        sharing.power.setEnabled(UserDefaults.standard.bool(forKey:Self.sharingAwakeKey))

        let display = menu.addItem(withTitle:"Keep display ready for screen sharing",
                                   action:#selector(toggleDisplayReady),keyEquivalent:"")
        display.target = self
        display.toolTip = "A trusted connection may light up the monitor on an awake, unlocked Mac. The display may stay on during active sharing."
        display.setAccessibilityHelp(display.toolTip)
        displayReadyItem = display
        sharing.displayPower.changed = { [weak self] in self?.updateDisplayPower() }
        sharing.displayPower.setEnabled(UserDefaults.standard.bool(forKey:Self.displayReadyKey))
    }

    private func updateDisplayPower() {
        displayReadyItem.state = sharing.displayPower.enabled ? .on : .off
        if #available(macOS 14.4, *) {
            displayReadyItem.subtitle = sharing.displayPower.holding ?
                "Display ready · Lock still ends sharing" : "May light the monitor · Set before sharing"
        }
    }

    @objc private func toggleDisplayReady() {
        if sharing.displayPower.enabled {
            sharing.displayPower.setEnabled(false)
            UserDefaults.standard.set(false,forKey:Self.displayReadyKey)
            return
        }
        guard !checkingDisplayPreference, let hub, hub.ready, !sharing.active, !appTask.active,
              window.isKeyWindow, window.attachedSheet == nil else { NSSound.beep(); return }
        checkingDisplayPreference = true
        let revision = sharing.revision
        Task { @MainActor in
            defer { checkingDisplayPreference = false }
            @MainActor func clean() async -> Bool {
                guard let status = try? await hub.status() else { return false }
                return self.hub === hub && hub.ready && self.sharing.revision == revision &&
                    !self.sharing.active && !self.appTask.active && !status.sharing &&
                    status.setup.trustedSession == nil && status.setup.screenRequest == nil &&
                    self.window.isVisible && NSApp.isActive && AssistIndicator.consoleAvailable
            }
            guard await clean(), window.attachedSheet == nil else { NSSound.beep(); return }
            let alert = NSAlert()
            alert.messageText = "Let approved connections wake this display?"
            alert.informativeText = "A pairing with full control can light up a sleeping monitor while this Mac is awake and unlocked. Anyone near the Mac may see the desktop. During sharing, the display can stay on and use more power.\n\nThis never unlocks the Mac or changes sleep settings. A new request that still needs your approval cannot wake the display."
            alert.addButton(withTitle:"Cancel")
            alert.addButton(withTitle:"Keep Display Ready")
            guard await alert.beginSheetModal(for:window) == .alertSecondButtonReturn else { return }
            // A share that starts while the sheet is visible invalidates this choice.
            guard await clean() else { NSSound.beep(); return }
            sharing.displayPower.setEnabled(true)
            UserDefaults.standard.set(true,forKey:Self.displayReadyKey)
        }
    }

    private func updateSharingPower() {
        sharingAwakeItem.state = sharing.power.enabled ? .on : .off
        if #available(macOS 14.4, *) {
            sharingAwakeItem.subtitle = sharing.power.holding ?
                "Idle sleep paused · Lock still ends sharing" : "Display sleep and lock stay unchanged"
        }
    }
    @objc private func toggleSharingAwake() {
        sharing.power.setEnabled(!sharing.power.enabled)
        UserDefaults.standard.set(sharing.power.enabled,forKey:Self.sharingAwakeKey)
    }

    private func updateWorkMenu() {
        workItem.isHidden = !activity.hasWork
        if workItem.title != activity.summary {
            workItem.title = activity.summary
            workItem.setAccessibilityLabel(activity.summary)
        }
        awakeItem.state = activity.enabled ? .on : .off
        if #available(macOS 14.4, *) {
            awakeItem.subtitle = activity.keepingAwake ? "Idle sleep paused · May use more power" : "Idle sleep only · May use more power"
        }
    }

    @objc private func toggleAwake() {
        activity.setEnabled(!activity.enabled)
        UserDefaults.standard.set(activity.enabled, forKey: Self.awakeKey)
    }

    private func showCoordinator(_ destination: DashboardNavigation.Destination) {
        if LocalServer.linked(web.url) { reload() }
        show(destination)
    }

    private func show(_ destination: DashboardNavigation.Destination? = nil) {
        if let destination { routes.request(destination) }
        // Launch Services may deliver the first request before applicationDidFinishLaunching.
        guard let window else { return }
        if NSApp.isHidden { NSApp.unhide(nil) }
        if window.isMiniaturized { window.deminiaturize(nil) }
        if !window.styleMask.contains(.fullScreen),
           let frame = Desktop.recoveryFrame(window.frame, visible: NSScreen.screens.map(\.visibleFrame)) {
            window.setFrame(frame, display: true)
        }
        if !NSApp.isActive { NSApp.activate() }
        window.makeKeyAndOrderFront(nil)
        if !NSApp.isActive { window.orderFrontRegardless() }
        if let sheet = window.attachedSheet { sheet.makeKeyAndOrderFront(nil); return }
        window.makeFirstResponder(web)
        if destination == nil, hub?.ready == true {
            web.evaluateJavaScript("window.dispatchEvent(new Event('lumaFocus'))")
        }
    }

    private func updateBadge(_ count: Int) {
        pending = count
        item.button?.title = count == 0 ? "" : " \(count)"
        let action = count == 0 ? "Show Luma" : (count == 1 ? "Review 1 request" : "Review \(count) requests")
        let label = audio.active ? "Luma · Notes microphone in use" : "Luma"
        item.button?.toolTip = count == 0 ? label : label + " · " + action
        item.button?.setAccessibilityLabel(item.button?.toolTip)
        showItem.title = action
        showItem.keyEquivalent = hasKey && count == 0 ? " " : ""
        showItem.keyEquivalentModifierMask = [.option]
    }

    private func stopWatching() {
        badgeTask?.cancel()
        badgeTask = nil
        activity.clear()
        sharing.power.clear()
        sharing.displayPower.clear()
    }

    private func watchApprovals(_ hub: Hub) {
        stopWatching()
        badgeTask = Task { @MainActor in
            while !Task.isCancelled, hub.ready {
                let revision = sharing.revision
                let requestedAt = ContinuousClock.now
                let latest = try? await hub.status()
                guard !Task.isCancelled, self.hub === hub, hub.ready else { return }
                activity.observe(latest, requestedAt: requestedAt)
                permissions.updateSetup(latest?.setup)
                if let status = latest, status.pending != pending { updateBadge(status.pending) }
                // A newer stop, console change or dashboard update takes
                // precedence over a possibly stale status response.
                if sharing.revision == revision { await sharing.observe(latest, requestedAt:requestedAt) }
                try? await Task.sleep(nanoseconds: sharing.active ? 2_000_000_000 : 5_000_000_000)
            }
        }
    }

    @objc private func openFromMenu() { fromStatus(.show) }

    @objc private func toggle(_ notification: Notification) {
        if window.isKeyWindow { NSApp.hide(nil) } else { show() }
    }

    private func start() {
        guard !retrying else { return }
        stopWatching()
        retrying = true
        show()
        spinner.startAnimation(nil)
        let next = Hub()
        hub = next
        clipboard.media.hub = next
        sharing.hub = next
        appTask.hub = next
        permissions.hub = next
        audio.hub = next
        next.stopped = { [weak self] in self?.problem("The local hub stopped unexpectedly.") }
        Task { @MainActor in
            do {
                try await next.start()
                retrying = false
                watchApprovals(next)
                reload()
                if CommandLine.arguments.contains("--review-access") { permissions.open() }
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

    // A user reload keeps the visible page and the running coordinator.
    // Ask the page about work at risk without copying draft text into AppKit.
    @objc private func reloadPage() {
        guard !checkingReload, hub?.ready == true, window.attachedSheet == nil,
              window.isKeyWindow, !web.isLoading else { return }
        guard let page = web.url, DashboardNavigation.isDashboard(page) else { reload(); return }
        checkingReload = true
        Task { @MainActor in
            defer { checkingReload = false }
            let state = try? await web.evaluateJavaScript("window.lumaReloadStatus?.() ?? 'unknown'") as? String
            guard web.url == page, !web.isLoading, window.attachedSheet == nil,
                  hub?.ready == true, window.isKeyWindow else { return }
            if audio.active || appTask.active || state == "busy" {
                let alert = NSAlert()
                alert.messageText = "Finish the current operation before reloading"
                alert.informativeText = "Stop any Notes recording or wait for the current save to finish, then press ⌘R."
                _ = await alert.beginSheetModal(for: window)
                return
            }
            if state != "ready" {
                let alert = NSAlert()
                alert.messageText = "Reload Luma?"
                alert.informativeText = "Unsent drafts and changes in open forms may be lost. Tasks already running on your machines will continue."
                alert.addButton(withTitle: "Cancel")
                alert.addButton(withTitle: "Reload")
                let answer = await alert.beginSheetModal(for: window)
                guard answer == .alertSecondButtonReturn, web.url == page, !web.isLoading,
                      !audio.active, hub?.ready == true else { return }
            }
            web.reloadFromOrigin()
        }
    }

    @objc private func reload() {
        guard let hub, hub.ready else { return }
        routes.detach()
        web.load(URLRequest(url: hub.dashboard, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func problem(_ message: String) {
        appTask.stop()
        agentWindow.restore()
        voice.stop()
        audio.stop()
        transcriber.cancel()
        if hub?.ready != true {
            routes.detach()
            sharing.clear()
            stopWatching()
            permissions.updateSetup(nil)
            updateBadge(0)
        }
        guard window.attachedSheet == nil else { return }
        clipboard.stop()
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

    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        await audio.permission(webView, origin: origin, frame: frame, type: type)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        audio.beginDownload(webView, action: navigationAction, transfer: download)
    }

    private func canUseLocalDocument(_ view: WKWebView, from frame: WKFrameInfo) -> Bool {
        let source = frame.securityOrigin, local = LocalServer.origin
        return view === web && frame.webView === view && view.window === window && !view.isLoading &&
            NSApp.isActive && window.isKeyWindow && window.isVisible && !window.isMiniaturized &&
            window.attachedSheet == nil && hub?.ready == true &&
            source.protocol == local.scheme && source.host == local.host && source.port == local.port &&
            ChatFilePicker.allows(frame: frame.request.url, page: view.url, main: frame.isMainFrame)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.request.url?.scheme == "blob" {
            Task { @MainActor in
                decisionHandler(await audio.allowDownload(webView, action: navigationAction) ? .download : .cancel)
            }
            return
        }
        if let url = navigationAction.request.url, url.scheme == "https" {
            let source = navigationAction.sourceFrame
            decisionHandler(.cancel)
            guard navigationAction.navigationType == .linkActivated, navigationAction.targetFrame == nil,
                  navigationAction.request.httpMethod == "GET", !navigationAction.shouldPerformDownload,
                  canUseLocalDocument(webView, from: source), DashboardLink.accepts(url) else { return }
            Task { @MainActor [weak self, weak webView] in
                guard let self, let webView else { return }
                let clicked = try? await webView.callAsyncJavaScript("return globalThis.takeDashboardLink?.(url) === true",
                    arguments: ["url": url.absoluteString], contentWorld: handoffWorld)
                guard clicked as? Bool == true, canUseLocalDocument(webView, from: source) else { return }
                NSWorkspace.shared.open(url)
            }
            return
        }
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
        appTask.stop()
        agentWindow.restore()
        voice.stop()
        audio.stop()
        transcriber.cancel()
        importPanel?.cancel(nil)
        importPanel = nil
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

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        appTask.stop()
        agentWindow.restore()
        voice.stop()
        audio.stop()
        reload()
    }

    // WKWebView requires a delegate to handle file inputs on macOS. Only
    // return an explicit choice to the originating dashboard document.
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard hub?.ready == true, webView === web, importPanel == nil, window.attachedSheet == nil,
              !parameters.allowsMultipleSelection, !parameters.allowsDirectories,
              ChatFilePicker.allows(frame: frame.request.url, page: webView.url, main: frame.isMainFrame)
        else { completionHandler(nil); return }
        Task { @MainActor in
            let kind: FileChoice
            if webView.url?.path == "/notes" {
                guard let noteKind = await audio.fileGesture(webView, frame: frame, selected: false)
                else { completionHandler(nil); return }
                kind = .note(noteKind)
            } else {
                switch await previewIntent(webView, selected: false) {
                case "preview": kind = .preview
                case "chat": kind = .chat
                default: completionHandler(nil); return
                }
            }
            guard importPanel == nil, canUseLocalDocument(webView, from: frame)
            else { completionHandler(nil); return }
            chooseFile(in: webView, frame: frame, kind: kind, completion: completionHandler)
        }
    }

    private enum FileChoice: Equatable { case chat, note(NoteAudio.FileKind), preview }

    private func previewIntent(_ view: WKWebView, selected: Bool) async -> String? {
        let value = try? await view.callAsyncJavaScript("return globalThis.takeWorkPreview?.(selected)",
            arguments: ["selected": selected], contentWorld: WorkPreviewPicker.world)
        return value as? String
    }

    private func chooseFile(in webView: WKWebView, frame: WKFrameInfo, kind: FileChoice,
                            completion: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        let extensions: [String]
        switch kind {
        case .chat:
            panel.title = "Add a file to this chat"
            panel.message = "Choose a UTF-8 text file up to 16 KiB. Review it in Luma before adding a copy."
            extensions = ["txt", "md", "json", "csv"]
        case .note(.transcript):
            panel.title = "Import a transcript"
            panel.message = "Choose one UTF-8 TXT, VTT, SRT or JSON file up to 2 MiB. Review the transcript locally before inserting text."
            extensions = NoteAudio.transcriptTypes
        case .note(.text):
            panel.title = "Insert text file"
            panel.message = "Choose a UTF-8 text, Markdown or CSV file up to 20,000 bytes. Its text will be inserted here and saved with this note."
            extensions = NoteAudio.textTypes
        case .preview:
            panel.title = "Preview a file"
            panel.message = "Only on this Mac. Text and code up to 512 KiB, PDFs and images up to 32 MiB, audio and video up to 512 MiB."
            extensions = WorkPreviewPicker.extensions
        }
        panel.prompt = kind == .preview ? "Preview" : kind == .note(.text) ? "Insert" : "Review"
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = false
        panel.resolvesAliases = false
        panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) }
        importPanel = panel
        panel.beginSheetModal(for: window) { [weak self, weak webView] response in
            guard let self, self.importPanel === panel else { completion(nil); return }
            self.importPanel = nil
            guard response == .OK, self.hub?.ready == true, let webView, self.web === webView,
                  ChatFilePicker.allows(frame: frame.request.url, page: webView.url, main: frame.isMainFrame),
                  panel.urls.count == 1, let url = panel.url
            else { completion(nil); return }
            if kind == .chat {
                completion(webView.url?.path != "/notes" && ChatFilePicker.isDocument(url) ? [url] : nil)
                return
            }
            Task { @MainActor in
                if kind == .preview {
                    guard await self.previewIntent(webView, selected: true) == "preview",
                          self.canUseLocalDocument(webView, from: frame), webView.url == LocalServer.origin,
                          WorkPreviewPicker.isDocument(url) else { completion(nil); return }
                    completion([url])
                    return
                }
                guard case .note(let noteKind) = kind,
                      await self.audio.fileGesture(webView, frame: frame, selected: true) == noteKind,
                      self.canUseLocalDocument(webView, from: frame),
                      noteKind == .text ? NoteAudio.textFile(url) : NoteAudio.transcriptFile(url)
                else { completion(nil); return }
                completion([url])
            }
        }
    }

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
