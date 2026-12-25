import AppKit
import WebKit
import UserNotifications
import UniformTypeIdentifiers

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
    private let permissions = PermissionGuide(reviewAtLaunch: CommandLine.arguments.contains("--review-access"))
    private let clipboard = ClipboardBridge()
    private var item: NSStatusItem!
    private var window: NSWindow!
    private var web: WKWebView!
    private var spinner: NSProgressIndicator!
    private var hub: Hub?
    private var retrying = false
    private var checkingReload = false
    private var badgeTask: Task<Void, Never>?
    // The wait between two looks at the hub, which a lock or an unlock of the Mac ends early.
    private var nap: Task<Void, Never>?
    private var pending = 0
    private var announced = Set<String>()
    private var showItem: NSMenuItem!
    private var recordingItem: NSMenuItem!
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
    private let keys = DashboardKey(dashboard: DashboardNavigation.isDashboard)
    private let presses = PressMessage(dashboard: DashboardNavigation.isDashboard)
    // The folder that the hub keeps its data in, by the same rule.
    private static let profile: URL = {
        if let home = ProcessInfo.processInfo.environment["LUMA_HOME"], home.hasPrefix("/") {
            return URL(fileURLWithPath: home)
        }
        return URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support/Luma")
    }()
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
        bridge.openAsk = { [weak self] in self?.show() }
        configureWindow()
        configureMenus()
        permissions.navigate = { [weak self] destination in
            self?.showCoordinator(destination)
        }
        permissions.notificationAccessChanged = { [weak self] in self?.bridge.refresh() }
        permissions.configureDisplay = { [weak self] action, panel in
            self?.openDisplaySetup(action, on: panel)
        }
        permissions.didReview = { [weak self] review in
            guard let self, hub?.ready == true else { return }
            updateDisplayDefaults()
            guard let web, !web.isLoading,
                  PermissionGuide.canPublish(to: web.url) else { return }
            web.callAsyncJavaScript("""
                if (location.pathname === '/linked' || location.pathname.startsWith('/linked/')) return
                window.lumaMacPermissionReview = review
                window.dispatchEvent(new Event('lumaMacPermissionChange'))
                """, arguments: ["review": review], in: nil, in: .page, completionHandler: nil)
        }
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
        bridge.refresh()
        if let window, hub?.ready == true, let web, !web.isLoading, DashboardNavigation.isDashboard(web.url) {
            permissions.refreshDashboard(on: window, linked: LocalServer.linked(web.url))
        } else {
            permissions.refreshIfVisible()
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
            self.sharing.setRecording(self.audio.active)
            self.updateBadge(self.pending)
        }
        shortcut("All Chats", symbol: "bubble.left.and.bubble.right", action: #selector(openChats))
        shortcut("Clipboard History", symbol: "doc.on.clipboard", action: #selector(openHistoryFromStatus))
        shortcut("Schedules", symbol: "calendar.badge.clock", action: #selector(openSchedules))
        #if compiler(>=6.0)
        if #available(macOS 15, *) {
            statusMenu.addItem(.separator())
            shortcut("Record Meeting or Screen…", symbol: "record.circle", action: #selector(openMeetingFromStatus))
        }
        #endif
        workItem = shortcut(activity.summary, symbol: "chart.bar", action: #selector(openWork))
        workItem.toolTip = "Open the dashboard to review work in progress"
        statusMenu.addItem(.separator())
        statusMenu.addItem(withTitle: "Quit Luma", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        sharing.install(in: web, menu: statusMenu)
        sharing.onReview = { [weak self] in self?.showCoordinator(.review) }
        sharing.onStopRecording = { [weak self] in self?.audio.stop() }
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
        virtualDisplay.changed = { [weak self] in self?.publishDisplaySetup() }
        virtualDisplay.verifyAutomatic = { [weak self] in
            await self?.idleForDisplaySetup(automatic: true) == true
        }
        virtualDisplay.install(in:app) { [weak self] in
            await self?.idleForDisplaySetup(automatic: false) == true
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
            file.addItem(DashboardNavigation.recordingMenuItem(target: self, action: #selector(openMeeting)))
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
            if shortcut.hidden { item.isHidden = true; item.allowsKeyEquivalentWhenHidden = true }
        }
        view.addItem(.separator())
        let history = view.addItem(withTitle: "Clipboard History", action: #selector(openHistory), keyEquivalent: "V")
        history.keyEquivalentModifierMask = [.option, .shift]
        history.target = self
        view.addItem(DashboardNavigation.panelMenuItem(target: self, action: #selector(openConductor)))
        let restore = view.addItem(withTitle:"Restore Full Window", action:#selector(restoreWindow), keyEquivalent:"")
        restore.target = self
        restore.isHidden = true
        agentWindow.changed = { [weak restore] pinned in restore?.isHidden = !pinned }
        view.addItem(withTitle: "Luma intelligence…", action: #selector(openAgent), keyEquivalent: "").target = self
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
        web = Dashboard.webView(frame: frame, timers: bridge, clipboard: clipboard, keys: keys, presses: presses)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.configuration.userContentController.addUserScript(WKUserScript(source: DashboardLink.gesture,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: handoffWorld))
        web.configuration.userContentController.addUserScript(WKUserScript(source: WorkPreviewPicker.gesture,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: WorkPreviewPicker.world))
        #if compiler(>=6.0)
        audio.openMeeting = { [weak self] in self?.meeting?.openSetup(forNote: true) }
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
        for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
            DistributedNotificationCenter.default().addObserver(self, selector: #selector(lockChanged),
                name: Notification.Name(name), object: nil)
        }
        let entry = PermissionEntry { [weak self] fullControl, device in
            guard let self, self.hub?.ready == true else { return }
            self.permissions.open(fullControl: fullControl, device: device)
        }
        web.configuration.userContentController.add(entry, name: "lumaPermissions")
        let displays = DisplaySetupEntry { [weak self] action in
            guard let self, hub?.ready == true else { return }
            openDisplaySetup(action, on: window)
        }
        web.configuration.userContentController.add(displays, name: "lumaDisplaySetup")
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
            meeting?.openSetup(forNote: false)
        }
    }

    @objc private func openChats() { fromStatus(.screen(.chats)) }
    @objc private func openHistoryFromStatus() { fromStatus(.clipboard) }
    @objc private func openSchedules() { fromStatus(.schedules) }
    @objc private func openMeetingFromStatus() { fromStatus(.record) }

    private var dashboardAcceptsShortcuts: Bool {
        guard let window else { return false }
        return NSApp.isActive && window.isKeyWindow && window.isVisible && !window.isMiniaturized
    }

    @objc private func openHistory() {
        guard dashboardAcceptsShortcuts else { return }
        openHistoryFromStatus()
    }
    @objc private func openMeeting() {
        guard dashboardAcceptsShortcuts else { return }
        openMeetingFromStatus()
    }
    @objc private func openSidebar(_ sender: NSMenuItem) {
        guard dashboardAcceptsShortcuts, let name = sender.representedObject as? String,
              let shortcut = DashboardNavigation.sidebar.first(where: { $0.page.rawValue == name }),
              let web, DashboardNavigation.isDashboard(web.url), !LocalServer.linked(web.url) else { return }
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('lumaSidebar',{detail:'\(shortcut.detail)'}))")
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
    @objc private func openSettings() {
        guard dashboardAcceptsShortcuts else { return }
        showCoordinator(.screen(.settings))
    }
    @objc private func openGuide() { NSWorkspace.shared.open(DashboardLink.guide) }
    @objc private func openSupport() { NSWorkspace.shared.open(DashboardLink.support) }
    @objc private func openConductor() {
        guard dashboardAcceptsShortcuts else { return }
        showCoordinator(.conductor)
    }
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
        publishDisplaySetup()
    }

    private func updateDisplayDefaults() {
        let eligible = permissions.displayEligible
        #if LUMA_VIRTUAL_DISPLAY
        virtualDisplay.updateEligibility(eligible)
        #endif
        let preference = UserDefaults.standard.object(forKey: Self.displayReadyKey) as? Bool
        let enabled = DisplaySetup.keepReady(preference: preference, eligible: eligible)
        if sharing.displayPower.enabled != enabled { sharing.displayPower.setEnabled(enabled) }
        else { publishDisplaySetup() }
    }

    private func publishDisplaySetup() {
        #if LUMA_VIRTUAL_DISPLAY
        let setup = DisplaySetup(displayReady: sharing.displayPower.enabled, virtualDisplay: virtualDisplay.enabled,
                                 virtualDisplayAvailable: virtualDisplay.available, virtualDisplayAutomatic: virtualDisplay.automatic)
        #else
        let setup = DisplaySetup(displayReady: sharing.displayPower.enabled, virtualDisplay: false,
                                 virtualDisplayAvailable: false, virtualDisplayAutomatic: false)
        #endif
        permissions.updateDisplay(setup)
        guard hub?.ready == true, let web, !web.isLoading, PermissionGuide.canPublish(to: web.url) else { return }
        web.callAsyncJavaScript("""
            if (location.pathname === '/linked' || location.pathname.startsWith('/linked/')) return
            window.lumaMacDisplaySetup = setup
            window.dispatchEvent(new Event('lumaMacDisplayChange'))
            """, arguments: ["setup": setup.dashboard], in: nil, in: .page, completionHandler: nil)
    }

    #if LUMA_VIRTUAL_DISPLAY
    private func idleForDisplaySetup(automatic: Bool) async -> Bool {
        guard let controller = hub, controller.ready, !checkingDisplayPreference, !sharing.active,
              !appTask.active, !audio.active, meeting?.clock.active != true else { return false }
        let revision = sharing.revision
        if automatic {
            guard permissions.displayEligible, SharingDisplayPower.unlocked(),
                  let grants = try? await controller.screenPermissions(),
                  grants.accessibility, grants.screenRecording, grants.postEvent,
                  let pairings = try? await controller.screenPairings(),
                  DisplaySetup.eligible(granted: true, pairings: pairings) else { return false }
        }
        guard let state = try? await controller.status(), hub === controller, controller.ready,
              sharing.revision == revision, !sharing.active, !appTask.active, !audio.active,
              !checkingDisplayPreference, meeting?.clock.active != true else { return false }
        if automatic {
            return DisplaySetup.canPrepare(state) && !voice.active &&
                permissions.displayEligible && SharingDisplayPower.unlocked()
        }
        return VirtualMonitorMenu.canChange(sharing: state.sharing, trusted: state.setup.trustedSession,
            request: state.setup.screenRequest, unlocked: NSApp.isProtectedDataAvailable && ShareDisplay.currentConsole)
    }
    #endif

    private func openDisplaySetup(_ action: DisplaySetup.Action, on panel: NSWindow) {
        guard panel.isKeyWindow, panel.attachedSheet == nil, NSApp.isActive, !checkingDisplayPreference else { return }
        #if LUMA_VIRTUAL_DISPLAY
        guard !virtualDisplay.changing else { return }
        #endif
        switch action {
        case .displayReady:
            confirmDisplayReady(on: panel)
        case .virtualDisplay:
            #if LUMA_VIRTUAL_DISPLAY
            virtualDisplay.configure()
            #else
            let alert = NSAlert()
            alert.messageText = "Virtual display unavailable"
            alert.informativeText = "This version of Luma needs a connected monitor for screen sharing."
            alert.beginSheetModal(for: panel)
            #endif
        }
    }

    @objc private func toggleDisplayReady() {
        // Only the native menu can opt out immediately. Dashboard and setup
        // buttons always show the current setting and ask for confirmation.
        if sharing.displayPower.enabled {
            sharing.displayPower.setEnabled(false)
            UserDefaults.standard.set(false,forKey:Self.displayReadyKey)
            return
        }
        openDisplaySetup(.displayReady, on: window)
    }

    private func confirmDisplayReady(on panel: NSWindow) {
        guard !checkingDisplayPreference, let hub, hub.ready, !sharing.active, !appTask.active,
              panel.isKeyWindow, panel.attachedSheet == nil else { NSSound.beep(); return }
        checkingDisplayPreference = true
        let revision = sharing.revision
        let enabling = !sharing.displayPower.enabled
        Task { @MainActor in
            defer { checkingDisplayPreference = false }
            @MainActor func clean() async -> Bool {
                guard let status = try? await hub.status() else { return false }
                return self.hub === hub && hub.ready && self.sharing.revision == revision &&
                    !self.sharing.active && !self.appTask.active && !status.sharing &&
                    status.setup.trustedSession == nil && status.setup.screenRequest == nil &&
                    self.sharing.displayPower.enabled != enabling && panel.isVisible && NSApp.isActive && AssistIndicator.consoleAvailable
            }
            guard await clean(), panel.isKeyWindow, panel.attachedSheet == nil else { NSSound.beep(); return }
            let alert = NSAlert()
            alert.messageText = enabling ? "Let approved connections wake this display?" : "Turn off display wake for screen sharing?"
            alert.informativeText = enabling ?
                "A pairing with full control can light up a sleeping monitor while this Mac is awake and unlocked. Anyone near the Mac may see the desktop. During sharing, the display can stay on and use more power.\n\nThis never unlocks the Mac or changes sleep settings. A new request that still needs your approval cannot wake the display." :
                "Luma will stop waking the display for approved connections. You may need to wake it on this Mac before sharing. This choice stays off when Luma restarts."
            alert.addButton(withTitle:"Cancel")
            alert.addButton(withTitle: enabling ? "Keep Display Ready" : "Turn Off")
            guard await alert.beginSheetModal(for:panel) == .alertSecondButtonReturn else { return }
            // A share that starts while the sheet is visible invalidates this choice.
            guard await clean() else { NSSound.beep(); return }
            UserDefaults.standard.set(enabling,forKey:Self.displayReadyKey)
            sharing.displayPower.setEnabled(enabling)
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

    /// Luma steps forward for a program that asks to use it: its window where one is open, else a notice
    /// of macOS, and the window where macOS shows none. The page draws the card.
    private func asked(_ asking: [Hub.Asking]) async {
        let fresh = asking.filter { !announced.contains($0.connection) }
        announced = Set(asking.map(\.connection))
        guard let first = fresh.first else { return }
        guard let window, !window.isVisible || window.isMiniaturized else { return show() }
        let center = UNUserNotificationCenter.current()
        let allowed = await center.notificationSettings().authorizationStatus
        guard allowed == .authorized || allowed == .provisional else { return show() }
        let content = UNMutableNotificationContent()
        content.title = "Allow \(first.name) to use Luma?"
        content.body = "Open Luma to answer."
        content.sound = .default
        let request = UNNotificationRequest(identifier: TimerBridge.askNotice + first.connection,
                                            content: content, trigger: nil)
        do { try await center.add(request) } catch { show() }
    }

    /// A notice on the Mac for each grant of full control. It counts as told once macOS accepted it; where
    /// notifications are off, Luma's own window says it when it is next open.
    private func tell(_ grants: [Hub.Granted]) async {
        var told = UserDefaults.standard.stringArray(forKey: "fullControlTold") ?? []
        let center = UNUserNotificationCenter.current()
        for granted in grants where !told.contains(granted.at) {
            let title = "Full control given", body = granted.name + " can now see and use this Mac."
            let allowed = await center.notificationSettings().authorizationStatus
            if allowed == .authorized || allowed == .provisional {
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                content.sound = .default
                let request = UNNotificationRequest(identifier: "full-control-" + granted.at, content: content,
                                                    trigger: nil)
                do { try await center.add(request) } catch { continue }
            } else {
                guard let window, window.isVisible, !window.isMiniaturized, window.attachedSheet == nil else { return }
                let alert = NSAlert()
                alert.messageText = title
                alert.informativeText = body
                // Not awaited: the status poll goes on while the sheet is open.
                alert.beginSheetModal(for: window, completionHandler: nil)
            }
            told.append(granted.at)
            UserDefaults.standard.set(Array(told.suffix(40)), forKey: "fullControlTold")
        }
    }

    /// One notice of macOS for the pairings that had full control at the update. Where notifications are off,
    /// the card in Luma's window says it.
    private func tellReview() async {
        guard !UserDefaults.standard.bool(forKey: "fullControlReviewTold") else { return }
        let center = UNUserNotificationCenter.current()
        let allowed = await center.notificationSettings().authorizationStatus
        guard allowed == .authorized || allowed == .provisional else { return }
        let content = UNMutableNotificationContent()
        content.title = "Your pairings have full control"
        content.body = "Open Luma to see which, and stop any of them."
        content.sound = .default
        let request = UNNotificationRequest(identifier: "full-control-review", content: content, trigger: nil)
        do { try await center.add(request) } catch { return }
        UserDefaults.standard.set(true, forKey: "fullControlReviewTold")
    }

    private func updateBadge(_ count: Int) {
        pending = count
        item.button?.title = count == 0 ? "" : " \(count)"
        let action = count == 0 ? "Show Luma" : (count == 1 ? "Review 1 request" : "Review \(count) requests")
        let label = audio.active ? "Luma · Notes microphone in use" : "Luma"
        item.button?.toolTip = count == 0 ? label : label + " · " + action
        item.button?.setAccessibilityLabel(item.button?.toolTip)
        showItem.title = action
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
                let latest = try? await hub.status(virtualDisplay: permissions.virtualDisplayReport,
                                                   permissionReview: permissions.permissionReviewReport)
                guard !Task.isCancelled, self.hub === hub, hub.ready else { return }
                activity.observe(latest, requestedAt: requestedAt)
                permissions.updateSetup(latest?.setup)
                if let latest { clipboard.follow(latest.setup.clipboard) }
                if let status = latest, status.pending != pending { updateBadge(status.pending) }
                if let status = latest { await asked(status.asking) }
                if let granted = latest?.setup.granted { await tell(granted) }
                if latest?.setup.controlReview != nil { await tellReview() }
                // A newer stop, console change or dashboard update takes
                // precedence over a possibly stale status response.
                if sharing.revision == revision { await sharing.observe(latest, requestedAt:requestedAt) }
                let wait = Task { _ = try? await Task.sleep(nanoseconds: sharing.active ? 2_000_000_000 : 5_000_000_000) }
                nap = wait
                await wait.value
            }
        }
    }

    // Tell the hub at once, and again after a second: the display and the protected data follow the lock.
    @objc private func lockChanged() {
        nap?.cancel()
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(1))
            self?.nap?.cancel()
        }
    }

    @objc private func openFromMenu() { fromStatus(.show) }

    private func start() {
        guard !retrying else { return }
        stopWatching()
        retrying = true
        show()
        spinner.startAnimation(nil)
        let next = Hub(linkKey: { LinkKey.read(profile: Luma.profile) },
                       wrapKey: { LinkKey.read(profile: Luma.profile, service: LinkKey.host) })
        hub = next
        keys.hub = next
        NoteTake.shared.connect(folder: Luma.profile, request: { next.localRequest("engine") })
        let prompt = PressPrompt(hub: next, window: { [weak self] in self?.window })
        presses.open = { "\(await prompt.open($0))" }
        presses.card = { try await next.pressCard($0) }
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
            } catch {
                retrying = false
                next.stop()
                problem(error.localizedDescription)
            }
        }
    }

    @objc private func openBrowser() {
        guard let hub, hub.ready else { return }
        Task { @MainActor in
            guard let url = try? await hub.dashboardCode() else { NSSound.beep(); return }
            NSWorkspace.shared.open(url)
        }
    }

    // A user reload keeps the visible page and the running coordinator.
    // Ask the page about work at risk without copying draft text into AppKit.
    @objc private func reloadPage() {
        guard dashboardAcceptsShortcuts, !checkingReload, hub?.ready == true,
              window.attachedSheet == nil, !web.isLoading else { return }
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
        if hub?.ready != true { clipboard.stop() }
        guard window.attachedSheet == nil else { return }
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

    private func canUseLocalDocument(_ view: WKWebView, from frame: WKFrameInfo, forInstall: Bool = false) -> Bool {
        let source = frame.securityOrigin, local = LocalServer.origin
        // The linked dashboard can open the local Install page without
        // acquiring access to sign-in, external links or file pickers.
        let allowed = forInstall ?
            frame.isMainFrame && DashboardNavigation.isDashboard(frame.request.url) && DashboardNavigation.isDashboard(view.url) :
            ChatFilePicker.allows(frame: frame.request.url, page: view.url, main: frame.isMainFrame)
        return view === web && frame.webView === view && view.window === window && !view.isLoading &&
            NSApp.isActive && window.isKeyWindow && window.isVisible && !window.isMiniaturized &&
            window.attachedSheet == nil && hub?.ready == true &&
            source.protocol == local.scheme && source.host == local.host && source.port == local.port && allowed
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.request.url?.scheme == "blob" {
            Task { @MainActor in
                decisionHandler(await audio.allowDownload(webView, action: navigationAction) ? .download : .cancel)
            }
            return
        }
        if let url = navigationAction.request.url,
           url.scheme == "https" || (LocalServer.owns(url) && url.path == "/install") {
            let source = navigationAction.sourceFrame
            let install = url.absoluteString == DashboardLink.install.absoluteString
            decisionHandler(.cancel)
            guard navigationAction.navigationType == .linkActivated,
                  navigationAction.targetFrame == nil || (install && navigationAction.targetFrame?.isMainFrame == true),
                  navigationAction.request.httpMethod == "GET", !navigationAction.shouldPerformDownload,
                  canUseLocalDocument(webView, from: source, forInstall: install), install || DashboardLink.accepts(url) else { return }
            Task { @MainActor [weak self, weak webView] in
                guard let self, let webView else { return }
                let clicked = try? await webView.callAsyncJavaScript("return globalThis.takeDashboardLink?.(url) === true",
                    arguments: ["url": url.absoluteString], contentWorld: handoffWorld)
                guard clicked as? Bool == true, canUseLocalDocument(webView, from: source, forInstall: install) else { return }
                if install { showCoordinator(.screen(.install)) }
                else { NSWorkspace.shared.open(url) }
            }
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
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        // The dashboard now owns the loading screen, including the mascot.
        if DashboardNavigation.isDashboard(webView.url) { spinner.stopAnimation(nil) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        spinner.stopAnimation(nil)
        if hub?.ready == true {
            routes.attach(webView)
            if DashboardNavigation.isDashboard(webView.url) {
                publishDisplaySetup()
                permissions.refreshDashboard(on: window, linked: LocalServer.linked(webView.url))
            }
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
              !parameters.allowsDirectories, !parameters.allowsMultipleSelection || NoteAudio.isEditor(webView.url),
              ChatFilePicker.allows(frame: frame.request.url, page: webView.url, main: frame.isMainFrame)
        else { completionHandler(nil); return }
        Task { @MainActor in
            let kind: FileChoice
            if DashboardNavigation.isUniverse(webView.url) {
                guard await audio.universeGesture(webView, frame: frame, selected: false)
                else { completionHandler(nil); return }
                kind = .universe
            } else if webView.url?.path == "/notes" || NoteAudio.isEditor(webView.url) {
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
            guard importPanel == nil, canUseLocalDocument(webView, from: frame),
                  parameters.allowsMultipleSelection == (kind == .note(.attachment))
            else { completionHandler(nil); return }
            chooseFile(in: webView, frame: frame, kind: kind, completion: completionHandler)
        }
    }

    private enum FileChoice: Equatable { case chat, note(NoteAudio.FileKind), preview, universe }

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
        case .note(.attachment):
            panel.title = "Attach files to this note"
            panel.message = "Choose up to 10 files, each up to 32 MiB. Attachments stay with the note."
            extensions = []
        case .universe:
            panel.title = "Choose a Universe original"
            panel.message = "Choose one file up to 25 MiB."
            extensions = []
        case .preview:
            panel.title = "Preview a file"
            panel.message = "Only on this Mac. Text and code up to 512 KiB, PDFs and images up to 32 MiB, audio and video up to 512 MiB."
            extensions = WorkPreviewPicker.extensions
        }
        let attach = kind == .note(.attachment)
        panel.prompt = attach ? "Attach" : kind == .preview ? "Preview" : kind == .note(.text) ? "Insert" : "Review"
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = attach
        panel.resolvesAliases = false
        if !attach && kind != .universe { panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) } }
        importPanel = panel
        panel.beginSheetModal(for: window) { [weak self, weak webView] response in
            guard let self, self.importPanel === panel else { completion(nil); return }
            self.importPanel = nil
            guard response == .OK, self.hub?.ready == true, let webView, self.web === webView,
                  ChatFilePicker.allows(frame: frame.request.url, page: webView.url, main: frame.isMainFrame),
                  attach || panel.urls.count == 1, let url = panel.urls.first
            else { completion(nil); return }
            if kind == .chat {
                completion(webView.url?.path != "/notes" && !NoteAudio.isEditor(webView.url) && ChatFilePicker.isDocument(url) ? [url] : nil)
                return
            }
            Task { @MainActor in
                if kind == .universe {
                    guard await self.audio.universeGesture(webView, frame: frame, selected: true),
                          self.canUseLocalDocument(webView, from: frame), NoteAudio.universeFile(url)
                    else { completion(nil); return }
                    completion([url])
                    return
                }
                if kind == .preview {
                    guard await self.previewIntent(webView, selected: true) == "preview",
                          self.canUseLocalDocument(webView, from: frame), webView.url == LocalServer.origin,
                          WorkPreviewPicker.isDocument(url) else { completion(nil); return }
                    completion([url])
                    return
                }
                guard case .note(let noteKind) = kind,
                      await self.audio.fileGesture(webView, frame: frame, selected: true) == noteKind,
                      self.canUseLocalDocument(webView, from: frame) else { completion(nil); return }
                switch noteKind {
                case .text: completion(NoteAudio.textFile(url) ? [url] : nil)
                case .transcript: completion(NoteAudio.transcriptFile(url) ? [url] : nil)
                case .attachment:
                    guard NoteAudio.attachmentFiles(panel.urls) else {
                        completion(nil)
                        let alert = NSAlert()
                        alert.messageText = "Choose up to 10 files"
                        alert.informativeText = "Choose nonempty files up to 32 MiB each. Folders, aliases and links are unavailable."
                        _ = await alert.beginSheetModal(for: self.window)
                        return
                    }
                    completion(panel.urls)
                }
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
