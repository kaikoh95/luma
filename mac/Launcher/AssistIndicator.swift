import AppKit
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

    var standbyAllowed: Bool { away.isEmpty && !needsIdle && trusted == nil }
    func canPrepare(_ id:String) -> Bool { standbyAllowed && !id.isEmpty && retired != id }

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

/// Hold only idle *system* sleep. Never ask for display power, change the
/// screen-lock timer, or retain the activity after the host stops responding.
@MainActor final class SharingPower {
    typealias Begin = (ProcessInfo.ActivityOptions,String) -> () -> Void
    private let lifetime: Duration
    private let begin: Begin
    private var expiry: Task<Void,Never>?
    private var release: (() -> Void)?
    private var session: String?
    private(set) var enabled = false
    var holding: Bool { release != nil }
    var changed: (() -> Void)?

    init(lifetime:Duration = .seconds(7),begin:@escaping Begin = { options,reason in
        let activity = ProcessInfo.processInfo.beginActivity(options:options,reason:reason)
        return { ProcessInfo.processInfo.endActivity(activity) }
    }) {
        self.lifetime = lifetime
        self.begin = begin
    }

    func setEnabled(_ value: Bool) {
        enabled = value
        if !value { clear() }
        changed?()
    }
    func confirm(_ id: String, active: Bool, visible: Bool, grants:Hub.ScreenPermissions?,
                 requestedAt:ContinuousClock.Instant = .now) {
        let until = requestedAt.advanced(by:lifetime)
        guard enabled, !id.isEmpty, active, visible, until > .now,
              let grants, grants.screenRecording, grants.accessibility, grants.postEvent else { clear(); return }
        if session != id { clear() }
        session = id
        if !holding {
            release = begin([.idleSystemSleepDisabled],"Luma is sharing this Mac with an approved viewer")
            changed?()
        }
        expiry?.cancel()
        expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(until:until,clock:.continuous) } catch { return }
            if !Task.isCancelled { self?.clear() }
        }
    }
    func clear() {
        expiry?.cancel()
        expiry = nil
        session = nil
        if let end = release {
            release = nil
            end()
            changed?()
        }
    }
    deinit {
        expiry?.cancel()
        release?()
    }
}

/// One red sign for what is shared or recorded. It takes the room of an
/// icon: the words stand in its menu and for a screen reader, never in the bar.
struct AssistSign: Equatable {
    enum Stop: String { case sharing = "Stop Sharing", recording = "Stop Recording" }
    @MainActor static var length: CGFloat { NSStatusItem.squareLength }
    var sharing = false, recording = false
    var active: Bool { sharing || recording }
    var title: String { "" }
    var stops: [Stop] { (sharing ? [.sharing] : []) + (recording ? [.recording] : []) }
    var label: String {
        guard active else { return "" }
        let state = sharing && recording ? "sharing this screen and recording" : sharing ? "sharing this screen" : "recording"
        return "Luma is \(state). " + stops.map(\.rawValue).joined(separator:", ")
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
    private var stopItem: NSStatusItem?
    private var stopLayout: Task<Void, Never>?
    private var requestPanel: NSPanel?
    private var stopPanel: NSPanel?
    var onReview: (() -> Void)?
    private var presence = AssistPresence()
    private let menuItem = NSMenuItem(title: AssistSign.Stop.sharing.rawValue, action: nil, keyEquivalent: "")
    var active: Bool { !menuItem.isHidden }
    private var sign = AssistSign()
    var onStopRecording: (() -> Void)?
    let power = SharingPower()
    let displayPower = SharingDisplayPower()
    private var displayStandby = false
    private var wakingID: String?
    private var displayID: CGDirectDisplayID?
    private var actionGrant: (id:String, flags:Hub.ScreenPermissions, expires:ContinuousClock.Instant)?
    private var available: Bool { Self.consoleAvailable && (displayID == nil || displayID == CGMainDisplayID()) }
    static var consoleAvailable: Bool {
        NSApp.isProtectedDataAvailable && ShareDisplay.state() == .ready && ShareDisplay.currentConsole
    }
    private var issue: ShareDisplay? {
        let status = ShareDisplay.state(), console = ShareDisplay.consoleIssue
        if console != .locked, status == .ready, let displayID, displayID != CGMainDisplayID() { return .inactive }
        return ShareDisplay.blocked(display: status, console: console) ??
            (NSApp.isProtectedDataAvailable ? nil : .consoleUnavailable)
    }
    // A status item can report isVisible even when macOS hides it for
    // lack of space. Require a usable button on the shared menu bar too.
    static func stopExposed(frame: NSRect, display: NSRect, rightArea: NSRect?,
                            menuVisible: Bool, unobscured: Bool) -> Bool {
        guard menuVisible, unobscured, !frame.isEmpty, display.contains(frame),
              frame.maxY >= display.maxY - 1 else { return false }
        // A notched display can have a one-point menu bar border below
        // the auxiliary area. Check the horizontal bounds of the safe area.
        guard let rightArea else { return true }
        return frame.minX >= rightArea.minX && frame.maxX <= rightArea.maxX
    }
    // The share ends where no Stop can be reached. A new sign or panel is parked off
    // the screen while it settles: that alone ends nothing.
    static func shareMustEnd(available: Bool, settling: Bool, exposed: Bool, panel: Bool = false) -> Bool {
        !available || (!settling && !exposed && !panel)
    }
    private var visibleStop: Bool {
        active && stopTask == nil && stopLayout == nil && (signExposed || panelExposed)
    }
    private var signExposed: Bool {
        guard let item = stopItem, item.isVisible, let button = item.button,
              button.isEnabled, !button.isHiddenOrHasHiddenAncestor, button.alphaValue > 0,
              item.menu?.items.contains(where: { $0.target === self && $0.action == #selector(stop) && !$0.isHidden }) == true,
              !button.bounds.isEmpty, button.visibleRect.contains(button.bounds.insetBy(dx:1,dy:1)),
              let window = button.window, window.isVisible, window.alphaValue > 0, !window.ignoresMouseEvents,
              let screen = NSScreen.screens.first, window.screen == screen else { return false }
        return Self.stopExposed(frame:window.frame,display:screen.frame,rightArea:screen.auxiliaryTopRightArea,
                                menuVisible:NSMenu.menuBarVisible(),unobscured:window.occlusionState.contains(.visible))
    }
    private var panelExposed: Bool {
        guard let panel = stopPanel, panel.isVisible, panel.alphaValue > 0, !panel.ignoresMouseEvents,
              panel.occlusionState.contains(.visible), let screen = NSScreen.screens.first,
              let button = panel.contentView as? NSButton, button.isEnabled, !button.isHidden else { return false }
        return screen.frame.contains(panel.frame)
    }
    // A full-screen app or a crowded menu bar can take the sign away. A small floating
    // panel then holds Stop Sharing, and stays until the share ends.
    private func placeStop() {
        guard active, stopTask == nil, stopLayout == nil, stopPanel == nil, !signExposed,
              let area = NSScreen.screens.first?.visibleFrame else { return }
        let frame = NSRect(x: area.maxX - 176, y: area.maxY - 48, width: 160, height: 36)
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.title = "Luma is sharing this screen"
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.canHide = false
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let button = NSButton(title: AssistSign.Stop.sharing.rawValue, target: self, action: #selector(stop))
        button.image = menuItem.image
        button.imagePosition = .imageLeading
        button.setAccessibilityLabel(AssistSign.Stop.sharing.rawValue)
        button.frame = NSRect(origin: .zero, size: frame.size)
        panel.contentView = button
        NotificationCenter.default.addObserver(self, selector: #selector(displaysChanged(_:)),
            name: NSWindow.didChangeOcclusionStateNotification, object: panel)
        stopPanel = panel
        panel.orderFrontRegardless()
        settleStop()
    }
    // AppKit can report intermediate frames. Withhold acknowledgements until they settle.
    private func settleStop() {
        stopLayout = Task { @MainActor [weak self] in
            do { try await Task.sleep(for:.milliseconds(400)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.stopLayout = nil
            self.checkStop()
        }
    }
    private func dismissStop() {
        if let stopPanel {
            NotificationCenter.default.removeObserver(self, name: nil, object: stopPanel)
            stopPanel.orderOut(nil)
        }
        stopPanel = nil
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
        menuItem.attributedTitle = NSAttributedString(string: AssistSign.Stop.sharing.rawValue, attributes: [.foregroundColor: NSColor.systemRed])
        menu.insertItem(menuItem, at: 0)
        // Protected-data availability is one signal, not a lock-state API.
        NotificationCenter.default.addObserver(self, selector:#selector(displaysChanged(_:)),
            name:NSApplication.didChangeScreenParametersNotification,object:nil)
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

    @objc private func displaysChanged(_ notification: Notification) {
        checkStop()
    }

    private func checkStop() {
        if available { placeStop() }
        if active && Self.shareMustEnd(available:available,settling:stopLayout != nil,
                                       exposed:signExposed,panel:panelExposed) {
            endSharing(issue:issue ?? .inactive)
        }
    }

    @objc private func presenceChanged(_ notification: Notification) {
        // Only an idle display may enter standby. A lock, sleep or display
        // interruption during a live session still retires that session.
        if notification.name == NSWorkspace.screensDidSleepNotification,
           displayPower.enabled, !active, wakingID == nil, presence.standbyAllowed {
            revision += 1
            dismissRequest()
            displayStandby = true
            return
        }
        if notification.name == NSWorkspace.screensDidWakeNotification, displayStandby {
            displayStandby = false
            return
        }
        let previous = presence.trusted ?? wakingID
        displayStandby = false
        displayPower.clear()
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
        if active || wakingID != nil {
            let sleeping = notification.name == NSWorkspace.willSleepNotification ||
                notification.name == NSWorkspace.screensDidSleepNotification
            let locked = issue == .locked
            endSharing(session:previous, issue:sleeping && !locked ? .asleep : issue ?? .consoleUnavailable)
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaAssist", message.frameInfo.isMainFrame, hub?.ready == true,
              let view = message.webView, view === dashboard,
              DashboardNavigation.isDashboard(view.url), !LocalServer.linked(view.url),
              LocalServer.owns(message.frameInfo.request.url), !LocalServer.linked(message.frameInfo.request.url),
              let body = message.body as? [String: Bool], let active = body["active"] else { return }
        guard stopTask == nil, presence.trusted == nil, wakingID == nil else { return }
        // The dashboard can only report an active flag. While asleep, wait
        // for a native poll with the exact approved session before acting.
        if !self.active, displayPower.enabled, ShareDisplay.state() == .asleep { return }
        revision += 1
        if active {
            guard !presence.needsIdle, available else { endSharing(); return }
            show()
        } else if self.active { clear() }
    }

    private func prepareDisplay(_ id:String, hub:Hub) async -> Bool {
        let before = revision, display = CGMainDisplayID()
        func stillAuthorized() -> Bool {
            !Task.isCancelled && self.hub === hub && hub.ready && revision == before &&
                displayPower.enabled && stopTask == nil && !active && presence.canPrepare(id) &&
                CGMainDisplayID() == display
        }
        guard stillAuthorized(), SharingDisplayPower.unlocked() else { return false }
        wakingID = id
        defer {
            wakingID = nil
            displayPower.finishWake()
        }
        let approval = try? await hub.approvedDisplay(id)
        guard stillAuthorized(), approval == id, SharingDisplayPower.unlocked() else { return false }
        if ShareDisplay.state(display) != .ready {
            guard displayPower.prepare(session:id,approvedID:approval,unlocked:true,display:ShareDisplay.state(display)) else { return false }
            for _ in 0..<24 {
                guard stillAuthorized(), NSApp.isProtectedDataAvailable, ShareDisplay.currentConsole else { return false }
                if ShareDisplay.state(display) == .ready { break }
                do { try await Task.sleep(for:.milliseconds(100)) } catch { return false }
            }
        }
        // If focus moved to a login prompt, stop before acknowledging the
        // indicator. No remote request, key or pointer event can unlock it.
        return stillAuthorized() && available && SharingDisplayPower.unlocked()
    }

    func observe(_ status: Hub.Status?, requestedAt:ContinuousClock.Instant = .now) async {
        guard stopTask == nil, let hub, hub.ready else { power.clear(); displayPower.clear(); return }
        guard let status else {
            dismissRequest()
            if active { endSharing() }
            return
        }
        let session = status.setup.trustedSession
        if !status.sharing || session == nil || session != presence.trusted {
            power.clear()
            displayPower.clear()
            actionGrant = nil
        }
        if displayPower.enabled, !active, presence.standbyAllowed, ShareDisplay.state() == .asleep {
            displayStandby = true
            dismissRequest()
            // Ordinary requests remain unapproved. They can expire normally
            // or be reviewed locally if the user returns before expiry.
            guard let session else { return }
            guard await prepareDisplay(session,hub:hub) else {
                if self.hub === hub, !Task.isCancelled { endSharing(session:session,issue:issue ?? .asleep) }
                return
            }
        }
        let usable = available
        switch presence.observe(sharing: status.sharing, session: session, available: usable) {
        case .idle:
            if active { clear() }
            if !presence.needsIdle, status.setup.screenRequest != nil {
                showRequest()
            } else { dismissRequest() }
        case .stop:
            endSharing(session:session, issue:issue)
        case .show:
            show()
            let before = revision
            await stopLayout?.value
            guard !Task.isCancelled, self.hub === hub, revision == before, stopTask == nil else { return }
            placeStop()
            await stopLayout?.value
            guard !Task.isCancelled, self.hub === hub, revision == before, stopTask == nil else { return }
            guard available, visibleStop else { endSharing(issue:issue); return }
            guard let session else { return }
            do { try await hub.acknowledgeIndicator(session) }
            catch {
                if self.hub === hub, revision == before { endSharing() }
                return
            }
            guard !Task.isCancelled, self.hub === hub, revision == before, stopTask == nil else { return }
            guard power.enabled || displayPower.enabled, visibleStop, available,
                  CGPreflightScreenCaptureAccess(), AXIsProcessTrusted(), CGPreflightPostEventAccess()
            else { power.clear(); displayPower.clear(); actionGrant = nil; return }
            // The separate action executable needs its own permissions. Avoid
            // launching it on every heartbeat, and never reuse a different
            // viewer's result or a stale sample after display sleep.
            if actionGrant?.id != session || (actionGrant?.expires ?? .now) <= .now {
                let flags = try? await hub.screenPermissions()
                guard !Task.isCancelled, self.hub === hub, revision == before, stopTask == nil else { return }
                actionGrant = flags.map { (session,$0,requestedAt + .seconds(10)) }
            }
            // The first poll can precede activation, and a permission
            // probe can take time. Recheck that same ID before a new hold.
            var sample = requestedAt
            if !status.sharing || requestedAt + .milliseconds(500) < .now {
                sample = .now
                let live = try? await hub.status()
                guard !Task.isCancelled, self.hub === hub, revision == before, stopTask == nil else { return }
                guard live?.sharing == true, live?.setup.trustedSession == session else {
                    power.clear(); displayPower.clear(); actionGrant = nil
                    return
                }
            }
            let visible = visibleStop && available
            power.confirm(session,active:true,visible:visible,grants:actionGrant?.flags,requestedAt:sample)
            displayPower.confirm(session:session,active:true,visible:visible,
                                 grants:actionGrant?.flags,requestedAt:sample)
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
        guard !sign.sharing else { return }
        onStart?()
        menuItem.isHidden = false
        displayID = CGMainDisplayID()
        sign.sharing = true
        guard drawSign() else { endSharing(issue:.inactive); return }
        // AppKit first parks the item offscreen. Also check dashboard-initiated sharing
        // without waiting for a poll.
        settleStop()
    }

    func clear() {
        power.clear()
        displayPower.clear()
        actionGrant = nil
        displayID = nil
        dismissRequest()
        dismissStop()
        revision += 1
        stopTask?.cancel()
        stopTask = nil
        menuItem.isHidden = true
        stopLayout?.cancel()
        stopLayout = nil
        sign.sharing = false
        drawSign()
    }

    /// The app says when a recording runs. Its Stop stands in the same sign.
    func setRecording(_ on: Bool) {
        guard sign.recording != on else { return }
        sign.recording = on
        drawSign()
    }

    @objc private func stopRecording() {
        onStopRecording?()
    }

    // Make, redraw or remove the one status item for what is active now.
    @discardableResult private func drawSign() -> Bool {
        guard sign.active else {
            if let item = stopItem {
                if let window = item.button?.window {
                    NotificationCenter.default.removeObserver(self,name:nil,object:window)
                }
                NSStatusBar.system.removeStatusItem(item)
                stopItem = nil
            }
            return true
        }
        let fresh = stopItem == nil
        let item = stopItem ?? NSStatusBar.system.statusItem(withLength:AssistSign.length)
        stopItem = item
        guard let button = item.button, let window = button.window else { return false }
        button.title = sign.title
        button.image = menuItem.image
        button.imagePosition = .imageOnly
        button.setAccessibilityLabel(sign.label)
        button.toolTip = sign.label
        let menu = NSMenu()
        for entry in sign.stops {
            let row = menu.addItem(withTitle:entry.rawValue,
                                   action:entry == .sharing ? #selector(stop) : #selector(stopRecording),keyEquivalent:"")
            row.target = self
        }
        item.menu = menu
        guard fresh else { return true }
        for name in [NSWindow.didChangeOcclusionStateNotification, NSWindow.didMoveNotification,
                     NSWindow.didChangeScreenNotification, NSWindow.didResizeNotification] {
            NotificationCenter.default.addObserver(self,selector:#selector(displaysChanged(_:)),name:name,object:window)
        }
        return true
    }

    @objc private func stop() {
        if active { endSharing(interactive: true) }
    }

    private func endSharing(interactive: Bool = false, session:String? = nil, issue:ShareDisplay? = nil) {
        power.clear()
        displayPower.clear()
        actionGrant = nil
        let id = session ?? presence.trusted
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
                var payload = ["op":"stop"]
                if let id {
                    payload["id"] = id
                    if let reason = issue?.reason { payload["screenReason"] = reason }
                }
                request.httpBody = try JSONEncoder().encode(payload)
                let config = URLSessionConfiguration.ephemeral
                config.connectionProxyDictionary = [:]
                let client = URLSession(configuration: config)
                defer { client.invalidateAndCancel() }
                let (_, response) = try await client.data(for: request)
                guard !Task.isCancelled else { return }
                guard let http = response as? HTTPURLResponse, http.url == request.url else {
                    throw URLError(.badServerResponse)
                }
                // The dashboard may have closed this same session first.
                // Confirm the old ID is gone without retrying an unscoped Stop.
                if http.statusCode == 403, let id, let current = try? await hub.status(),
                   current.setup.trustedSession != id, !current.sharing {
                    if !Task.isCancelled { self?.clear() }
                    return
                }
                guard (200...299).contains(http.statusCode) else { throw URLError(.badServerResponse) }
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
