import AppKit
import ApplicationServices
import SwiftUI
import UserNotifications
import LocalAuthentication
import WebKit

struct DisplaySetup: Equatable {
    enum Action: String { case displayReady, virtualDisplay }
    let displayReady: Bool
    let virtualDisplay: Bool
    let virtualDisplayAvailable: Bool
    let virtualDisplayAutomatic: Bool

    static func eligible(granted: Bool, pairings: Hub.ScreenPairings?) -> Bool {
        granted && pairings?.requests == true && pairings?.devices.isEmpty == false
    }

    static func keepReady(preference: Bool?, eligible: Bool) -> Bool {
        preference ?? eligible
    }

    static func accessChanged(from previous: Hub.SetupStatus, to current: Hub.SetupStatus) -> Bool {
        previous.screenPaired != current.screenPaired || previous.screenAccounts != current.screenAccounts ||
            previous.linked != current.linked
    }

    static func canPrepare(_ status: Hub.Status) -> Bool {
        status.pending == 0 && status.working == 0 && status.waiting == 0 &&
            !status.sharing && status.setup.trustedSession == nil && status.setup.screenRequest == nil &&
            status.setup.screenPaired != false
    }

    var dashboard: [String: Bool] {
        ["displayReady": displayReady, "virtualDisplay": virtualDisplay,
         "virtualDisplayAvailable": virtualDisplayAvailable, "virtualDisplayAutomatic": virtualDisplayAutomatic]
    }

    // Only the one handle owned by VirtualMonitorMenu counts here.
    var virtualDisplayReport: String {
        guard virtualDisplayAvailable else { return "unsupported" }
        return (virtualDisplay ? "1" : "0") + (virtualDisplayAutomatic ? "-auto" : "-manual")
    }
}

// A page can ask to open a local confirmation. It cannot choose a setting.
@MainActor
final class DisplaySetupEntry: NSObject, WKScriptMessageHandler {
    private let show: (DisplaySetup.Action) -> Void
    init(show: @escaping (DisplaySetup.Action) -> Void) { self.show = show }

    static func action(_ body: Any, frame: URL?, page: URL?, main: Bool) -> DisplaySetup.Action? {
        guard main, PermissionGuide.canPublish(to: frame), PermissionGuide.canPublish(to: page),
              let value = body as? String else { return nil }
        return DisplaySetup.Action(rawValue: value)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaDisplaySetup", let web = message.webView, !web.isLoading,
              web.window?.isKeyWindow == true, NSApp.isActive,
              let action = Self.action(message.body, frame: message.frameInfo.request.url,
                                       page: web.url, main: message.frameInfo.isMainFrame) else { return }
        show(action)
    }
}

enum MacPermission: CaseIterable, Hashable {
    case notifications, accessibility, screenRecording
    enum Grant { case available, allowed, windowsOnly, denied }
    enum Prompt {
        case notifications, accessibility, input, screenRecording

        var title: String {
            switch self {
            case .notifications: return "Allow timer alerts…"
            case .accessibility: return "Request Accessibility…"
            case .input: return "Request input control…"
            case .screenRecording: return "Request Screen Recording…"
            }
        }
    }

    func prompt(for grant: Grant?) -> Prompt? {
        switch (self, grant) {
        case (.notifications, .available): return .notifications
        case (.accessibility, .available): return .accessibility
        case (.accessibility, .windowsOnly): return .input
        case (.screenRecording, .available): return .screenRecording
        default: return nil
        }
    }

    var title: String {
        switch self {
        case .notifications: return "Timer notifications"
        case .accessibility: return "Accessibility"
        case .screenRecording: return "Screen Recording"
        }
    }
    var settingsPath: String {
        switch self {
        case .notifications: return "Notifications → Luma"
        case .accessibility: return "Privacy & Security → Accessibility"
        case .screenRecording: return "Privacy & Security → Screen & System Audio Recording"
        }
    }
    var settingsURL: URL {
        let pane: String
        switch self {
        case .notifications: pane = "com.apple.Notifications-Settings.extension"
        case .accessibility: pane = "com.apple.preference.security?Privacy_Accessibility"
        case .screenRecording: pane = "com.apple.preference.security?Privacy_ScreenCapture"
        }
        return URL(string: "x-apple.systempreferences:" + pane)!
    }
    var symbol: String {
        switch self {
        case .notifications: return "bell"
        case .accessibility: return "macwindow.on.rectangle"
        case .screenRecording: return "display"
        }
    }
    var explanation: String {
        switch self {
        case .notifications:
            return "Get a sound and a banner when a Mac timer ends, even with the dashboard closed. Timers still run without alerts."
        case .accessibility:
            return "Let Luma arrange windows and send clicks, scrolling and keystrokes in approved sessions. This gives Luma broad control over other apps."
        case .screenRecording:
            return "Show your main display to the approved viewer, including other apps and notifications. Close private windows before sharing."
        }
    }
}

// Preflight checks are read-only. The dashboard can open this guide, but
// only a native button requests the specific permission it describes.
@MainActor
final class PermissionGuideState: ObservableObject {
    // Persist only what the person has already been reminded about. Never
    // infer a grant from preferences, even if a previous build was ready.
    enum Review: String {
        case reviewed, both, accessibility, screenRecording, input, helper

        static let key = "LumaSetupReviewed"
        static func previouslyReviewed(_ settings: [String: Any]) -> Bool {
            settings.contains { name, value in
                name.hasPrefix(key + ".") && value as? Bool == true
            }
        }
    }

    struct Access {
        let previous: () -> Review?
        let remember: (Review) -> Void
        let check: (MacPermission) async -> MacPermission.Grant
        let request: (MacPermission.Prompt) async -> Void
        let settings: (MacPermission) -> Bool

        @MainActor static var system: Access {
            let defaults = UserDefaults.standard
            let key = Review.key
            if defaults.object(forKey: key) == nil,
               let id = Bundle.main.bundleIdentifier,
               let settings = defaults.persistentDomain(forName: id),
               Review.previouslyReviewed(settings) {
                defaults.set(Review.reviewed.rawValue, forKey: key)
            }
            return Access(
                previous: { defaults.string(forKey: key).flatMap(Review.init(rawValue:)) },
                remember: { defaults.set($0.rawValue, forKey: key) },
                check: { permission in
                    switch permission {
                    case .notifications:
                        let settings = await UNUserNotificationCenter.current().notificationSettings()
                        switch settings.authorizationStatus {
                        case .authorized, .provisional: return .allowed
                        case .notDetermined: return .available
                        default: return .denied
                        }
                    case .accessibility:
                        // Match the two independent checks in AssistCommand.
                        guard AXIsProcessTrusted() else { return .available }
                        return CGPreflightPostEventAccess() ? .allowed : .windowsOnly
                    case .screenRecording: return CGPreflightScreenCaptureAccess() ? .allowed : .available
                    }
                },
                request: { prompt in
                    switch prompt {
                    case .notifications:
                        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                    case .accessibility:
                        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                        _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
                    case .input:
                        _ = CGRequestPostEventAccess()
                    case .screenRecording:
                        _ = CGRequestScreenCaptureAccess()
                    }
                },
                settings: { NSWorkspace.shared.open($0.settingsURL) }
            )
        }
    }

    weak var hub: Hub?
    var probe: (() async throws -> Hub.ScreenPermissions)?
    @Published private(set) var helper: Hub.ScreenPermissions?
    @Published private(set) var checkedHelper = false
    @Published private(set) var pairings: Hub.ScreenPairings?
    @Published private(set) var trustBusy = false
    @Published private(set) var trustHint: String?

    @Published var configuring: Hub.ScreenPairings.Device?
    @Published var fullControlFirst = false
    private var selectSingle = false

    // The pairing that has just been made here. Only that exact one is opened, whatever its name.
    private var selectID: String?

    func prepareControl(_ focus: Bool, device: String? = nil) {
        configuring = nil
        trustHint = nil
        fullControlFirst = focus
        selectSingle = focus && device == nil
        selectID = focus ? device : nil
    }

    func choose(_ device: Hub.ScreenPairings.Device) {
        guard !trustBusy, !device.trusted, pairings?.devices.contains(device) == true else { return }
        selectSingle = false
        selectID = nil
        trustHint = nil
        configuring = device
    }

    func updatePairings(_ devices: Hub.ScreenPairings?) {
        pairings = devices
        if let selected = configuring, let devices, !devices.devices.contains(selected) {
            configuring = nil
            fullControlFirst = true
            trustHint = devices.devices.contains(where: { $0.id == selected.id && $0.trusted }) ?
                "Full control is on for \(selected.name)." : "Pairing changed. Choose a current pairing."
        }
        if let wanted = selectID, let devices {
            selectID = nil
            if let device = devices.devices.first(where: { $0.id == wanted }) { choose(device) }
        }
        if selectSingle, let devices {
            selectSingle = false
            if let pending = devices.devices.first(where: { $0.requestId != nil }) { choose(pending) }
            else if devices.devices.count == 1, let device = devices.devices.first { choose(device) }
        }
    }

    func changeTrust(_ device: Hub.ScreenPairings.Device, agent: Bool) async {
        guard !trustBusy, let hub, pairings?.devices.contains(device) == true else { return }
        trustBusy = true
        trustHint = nil
        defer { trustBusy = false }
        do {
            if !device.trusted {
                guard screenReady else { return }
                let auth = LAContext()
                let ok = try await auth.evaluatePolicy(.deviceOwnerAuthentication, localizedReason:
                    "Allow full control from this Luma pairing without asking on this Mac each time.")
                guard ok, self.hub === hub, screenReady, configuring == device, pairings?.devices.contains(device) == true else { return }
            }
            try await hub.trust(device, enabled: !device.trusted, agent: !device.trusted && agent)
        } catch {
            trustHint = "Access change not confirmed. Check permissions and the pairing, then try again."
        }
        await refresh()
    }

    /// Adds or takes back Luma's own work on the screen for a pairing that has full control.
    func changeAgent(_ device: Hub.ScreenPairings.Device) async {
        guard !trustBusy, device.trusted, let hub, pairings?.devices.contains(device) == true else { return }
        trustBusy = true
        trustHint = nil
        defer { trustBusy = false }
        do {
            if !device.agent {
                let ok = try await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason:
                    "Let Luma work on the screen for this pairing.")
                guard ok, self.hub === hub, screenReady, pairings?.devices.contains(device) == true else { return }
            }
            try await hub.trust(device, enabled: true, agent: !device.agent)
        } catch {
            trustHint = "That did not change. Try again."
        }
        await refresh()
    }

    var screenReady: Bool {
        screenGrantCount == 2 && helper?.screenRecording == true && helper?.accessibility == true && helper?.postEvent == true
    }

    private var review: Review? {
        guard let count = screenGrantCount else { return nil }
        if count == 0 { return .both }
        if grants[.screenRecording] != .allowed { return .screenRecording }
        if grants[.accessibility] == .windowsOnly { return .input }
        if grants[.accessibility] != .allowed { return .accessibility }
        // A missing probe result isn't evidence of a revoked grant.
        guard helper != nil else { return nil }
        return screenReady ? .reviewed : .helper
    }

    // The status heartbeat reuses the dashboard check without probing the helper again.
    var permissionReviewReport: String { review?.rawValue ?? "unknown" }

    var helperMessage: String {
        guard checkedHelper else { return "Checking the installed helper…" }
        guard let helper else { return "Helper unavailable. Reopen the installed Luma app and check again." }
        if screenReady { return "Luma and the helper have screen and input access." }
        if screenGrantCount == 2 {
            return "Luma has both permissions. Reopen Luma to refresh the helper, then check again."
        }
        if helper.screenRecording && helper.accessibility && helper.postEvent {
            return "The helper is ready. Reopen Luma to refresh its permission status."
        }
        switch review {
        case .screenRecording: return "Allow Screen Recording on this Mac to share the display."
        case .accessibility: return "Allow Accessibility on this Mac for remote clicks and typing."
        case .input: return "Allow input control on this Mac for remote clicks and typing."
        default: return "Allow Accessibility and Screen Recording on this Mac to enable screen control."
        }
    }

    private let access: Access
    private var revision = 0
    @Published private(set) var grants = [MacPermission: MacPermission.Grant]()
    @Published private var requested = Set<MacPermission.Prompt>()
    @Published private(set) var requesting: MacPermission?
    @Published private(set) var settingsHint: String?
    @Published private(set) var setup: Hub.SetupStatus?
    @Published var displaySetup: DisplaySetup?
    @Published var showTools = false
    @Published var alertsFirst = false
    var notificationAccessChanged: (() -> Void)?
    var didReview: ((String) -> Void)?

    init(access: Access) { self.access = access }
    var hasReviewed: Bool { access.previous() != nil }

    func shouldOffer(visible: Bool, active: Bool) -> Bool {
        guard visible, active, let review, review != .reviewed else { return false }
        guard let previous = access.previous() else { return true }
        return pairings?.requests == true && previous != review
    }

    func markSeen() {
        if let review, access.previous() != review { access.remember(review) }
    }

    func updateSetup(_ status: Hub.SetupStatus?) {
        if setup != status { setup = status }
    }

    var screenGrantCount: Int? {
        guard let input = grants[.accessibility], let display = grants[.screenRecording] else { return nil }
        return [input, display].filter { $0 == .allowed }.count
    }

    func nextPrompt(_ permission: MacPermission) -> MacPermission.Prompt? {
        guard let prompt = permission.prompt(for: grants[permission]), !requested.contains(prompt) else { return nil }
        return prompt
    }

    func refresh() async {
        revision += 1
        let current = revision
        var next = [MacPermission: MacPermission.Grant]()
        for p in MacPermission.allCases { next[p] = await access.check(p) }
        let flags = try? await probe?()
        let devices = try? await hub?.screenPairings()
        guard current == revision else { return }
        helper = flags
        checkedHelper = true
        updatePairings(devices)
        let newAlerts = next[.notifications] == .allowed && grants[.notifications] != .allowed
        grants = next
        // After a successful check, a later loss of access warrants a fresh reminder.
        if screenReady { markSeen() }
        // A reloaded dashboard needs the result even if no grants changed.
        didReview?(permissionReviewReport)
        if newAlerts { notificationAccessChanged?() }
    }

    func request(_ permission: MacPermission, prompt: MacPermission.Prompt) async {
        guard requesting == nil, nextPrompt(permission) == prompt else { return }
        requesting = permission
        defer { requesting = nil }
        // Only request the exact permission explained by the button the user
        // pressed, even if System Settings changed while this panel was open.
        if permission.prompt(for: await access.check(permission)) == prompt {
            requested.insert(prompt)
            await access.request(prompt)
        }
        // Accessibility prompts can finish asynchronously. Show each actual
        // status and check again when the person returns from System Settings.
        await refresh()
    }

    func settings(_ permission: MacPermission) {
        settingsHint = access.settings(permission) ? nil : "Open System Settings → " + permission.settingsPath + "."
    }
}

@MainActor
final class PermissionGuide: NSObject {
    private let state = PermissionGuideState(access: .system)
    private let reviewAtLaunch: Bool

    init(reviewAtLaunch: Bool = false) {
        self.reviewAtLaunch = reviewAtLaunch
    }

    weak var hub: Hub? {
        didSet {
            state.hub = hub
            state.probe = { [weak hub] in
                guard let hub else { throw StartupError("Coordinator unavailable.") }
                return try await hub.screenPermissions()
            }
        }
    }
    private weak var dashboard: NSWindow?
    private var banner: NSTitlebarAccessoryViewController?
    private var window: NSWindow?
    private var offeredAlerts = false
    private var checkedAtLaunch = false
    private var refreshing = false
    private var linkedDashboard = false
    private var lastSetup: Hub.SetupStatus?

    static func canPublish(to url: URL?) -> Bool {
        DashboardNavigation.isDashboard(url) && !LocalServer.linked(url)
    }

    func attach(to dashboard: NSWindow) {
        let center = NotificationCenter.default
        center.removeObserver(self)
        self.dashboard = dashboard
        for name in [NSWindow.didResizeNotification, NSWindow.didChangeScreenNotification] {
            center.addObserver(self, selector: #selector(dashboardResized(_:)), name: name, object: dashboard)
        }
    }

    @objc private func dashboardResized(_ notification: Notification) {
        guard let window, window.isVisible else { return }
        fit(window)
    }

    static func placement(for dashboard: NSRect, visible: NSRect, width: CGFloat) -> NSRect {
        let width = min(width, visible.width)
        let height = min(dashboard.height, visible.height)
        let left = min(max(floor(dashboard.midX - width / 2), visible.minX), visible.maxX - width)
        let top = min(max(dashboard.maxY, visible.minY + height), visible.maxY)
        return NSRect(x: left, y: top - height, width: width, height: height)
    }

    private func fit(_ panel: NSWindow) {
        guard let dashboard, let screen = dashboard.screen ?? NSScreen.main else { return }
        let frame = Self.placement(for: dashboard.frame, visible: screen.visibleFrame, width: panel.frame.width)
        panel.maxSize = NSSize(width: screen.visibleFrame.width, height: frame.height)
        if panel.frame != frame { panel.setFrame(frame, display: panel.isVisible) }
    }

    var navigate: ((DashboardNavigation.Destination) -> Void)?
    var configureDisplay: ((DisplaySetup.Action, NSWindow) -> Void)?
    var displayEligible: Bool { DisplaySetup.eligible(granted: state.screenReady, pairings: state.pairings) }
    var virtualDisplayReport: String? { state.displaySetup?.virtualDisplayReport }
    var permissionReviewReport: String { state.permissionReviewReport }
    func updateDisplay(_ setup: DisplaySetup) {
        if state.displaySetup != setup { state.displaySetup = setup }
    }
    var notificationAccessChanged: (() -> Void)? {
        didSet { state.notificationAccessChanged = notificationAccessChanged }
    }
    var didReview: ((String) -> Void)? {
        didSet { state.didReview = didReview }
    }
    var isVisible: Bool { window?.isVisible == true }
    func updateSetup(_ status: Hub.SetupStatus?) {
        state.updateSetup(status)
        guard let status else { return }
        if let lastSetup, DisplaySetup.accessChanged(from: lastSetup, to: status) {
            // Changes to local sharing access can happen entirely inside
            // the dashboard. Keep the previous sample for the next poll if
            // another check is in flight or the coordinator is unavailable.
            guard !refreshing else { return }
            refreshGuide()
        } else if isVisible && state.pairings == nil { refreshIfVisible() }
        lastSetup = status
    }

    func refreshDashboard(on dashboard: NSWindow, linked: Bool) {
        linkedDashboard = linked
        if !linked && banner != nil && !offeredAlerts { dismissBanner() }
        // Returning from System Settings can change the owner's portal warning
        // even when this Mac currently has its linked dashboard open.
        guard !refreshing else { return }
        refreshing = true
        Task { @MainActor [weak self, weak dashboard] in
            guard let self else { return }
            defer { refreshing = false }
            await state.refresh()
            if isVisible {
                if !state.alertsFirst { state.markSeen() }
                return
            }
            guard !checkedAtLaunch, let dashboard, banner == nil, dashboard.isVisible,
                  !dashboard.isMiniaturized, NSApp.isActive else { return }
            checkedAtLaunch = true
            guard state.shouldOffer(visible: dashboard.isVisible, active: NSApp.isActive) else { return }
            if reviewAtLaunch { open() }
            else {
                // The local workspace renders the current status inline.
                if linkedDashboard { showBanner(on: dashboard, alerts: false) }
                state.markSeen()
            }
        }
    }

    func offerAlerts(on dashboard: NSWindow) {
        guard !offeredAlerts, banner == nil, !isVisible, NSApp.isActive, dashboard.isKeyWindow,
              state.hasReviewed else { return }
        offeredAlerts = true
        showBanner(on: dashboard, alerts: true)
    }

    private func showBanner(on dashboard: NSWindow, alerts: Bool) {
        let strip = NSHostingView(rootView: PermissionBanner(alerts: alerts,
            review: { [weak self] in self?.open(alertsFirst: alerts) }, skip: { [weak self] in self?.dismissBanner() }))
        strip.sizingOptions = []
        strip.frame = NSRect(x: 0, y: 0, width: dashboard.contentLayoutRect.width, height: 64)
        strip.autoresizingMask = [.width]
        let item = NSTitlebarAccessoryViewController()
        item.layoutAttribute = .bottom
        item.automaticallyAdjustsSize = false
        item.view = strip
        banner = item
        dashboard.addTitlebarAccessoryViewController(item)
    }

    private func dismissBanner() {
        if let dashboard, let index = dashboard.titlebarAccessoryViewControllers.firstIndex(where: { $0 === banner }) {
            dashboard.removeTitlebarAccessoryViewController(at: index)
        }
        banner = nil
    }

    func refreshIfVisible() {
        if isVisible { refreshGuide() }
    }

    private func refreshGuide() {
        guard !refreshing else { return }
        refreshing = true
        Task {
            defer { refreshing = false }
            await state.refresh()
            if isVisible && !state.alertsFirst { state.markSeen() }
        }
    }

    func open(alertsFirst: Bool = false, fullControl: Bool = false, device: String? = nil) {
        guard !state.trustBusy else { window?.makeKeyAndOrderFront(nil); return }
        state.prepareControl(fullControl, device: device)
        checkedAtLaunch = true
        if !alertsFirst { state.markSeen() }
        state.alertsFirst = alertsFirst
        state.showTools = false
        dismissBanner()
        if window == nil {
            let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 606, height: 600),
                                 styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                 backing: .buffered, defer: false)
            panel.title = "Mac permissions & setup"
            panel.isReleasedWhenClosed = false
            panel.isRestorable = false
            panel.tabbingMode = .disallowed
            panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            let content = NSHostingView(rootView: PermissionPanel(state: state,
                configureDisplay: { [weak self, weak panel] action in
                    if let panel { self?.configureDisplay?(action, panel) }
                },
                navigate: { [weak self, weak panel] destination in
                    panel?.close()
                    self?.navigate?(destination)
                }, close: { [weak panel] in panel?.close() }))
            // AppKit owns the frame. SwiftUI must not promote the height of all
            // permission cards to a window minimum when the probe completes.
            content.sizingOptions = []
            panel.contentView = content
            panel.contentMinSize = NSSize(width: 440, height: 370)
            window = panel
        }
        if NSApp.isHidden { NSApp.unhideWithoutActivation() }
        if window?.isMiniaturized == true { window?.deminiaturize(nil) }
        if let window { fit(window) }
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate()
        refreshIfVisible()
    }
}

private struct PermissionBanner: View {
    let alerts: Bool
    var review: () -> Void
    var skip: () -> Void

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: alerts ? "bell" : "sparkles")
                .font(.title2).foregroundStyle(.teal).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(alerts ? "Want a timer alert?" : "Before you leave this Mac").font(.headline)
                Text(alerts ? "You can turn on notifications for active timers." :
                     "Check screen permissions and choose who can connect.").foregroundStyle(.secondary)
            }
            Spacer()
            Button("Not now", action: skip)
            Button(alerts ? "Review alerts…" : "Review access…", action: review)
                .buttonStyle(.borderedProminent).tint(.teal)
        }
        .padding(.horizontal, 22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.teal.opacity(0.07))
    }
}

private struct PermissionPanel: View {
    @ObservedObject var state: PermissionGuideState
    @State private var agentAccess = false
    var configureDisplay: (DisplaySetup.Action) -> Void
    var navigate: (DashboardNavigation.Destination) -> Void
    var close: () -> Void

    var body: some View {
        if let device = state.configuring {
            fullControl(device).id(device.id)
        } else {
            overview
        }
    }

    private var overview: some View {
        VStack(spacing: 0) {
            VStack(spacing: 16) {
                HStack(spacing: 12) {
                    Image(nsImage: NSApp.applicationIconImage)
                        .resizable().frame(width: 50, height: 50).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Before you leave this Mac").font(.title2.weight(.semibold))
                            .accessibilityAddTraits(.isHeader)
                        Text("Keep Luma running and the Mac awake for remote sessions.")
                            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer()
                }
                Picker("Setup", selection: $state.showTools) {
                    Text("Mac permissions").tag(false)
                    Text("AI & devices").tag(true)
                }.labelsHidden().pickerStyle(.segmented)
            }
            .padding(.horizontal, 22).padding(.top, 16).padding(.bottom, 12)
            Divider()
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 12) {
                    if state.showTools {
                        tools
                    } else {
                        if state.alertsFirst { alerts }
                        if state.fullControlFirst { trustedControls }
                        supervised
                        if !state.fullControlFirst { trustedControls }
                        if !state.alertsFirst { alerts }
                        Text(state.settingsHint ?? "If macOS asks you to restart Luma, quit and reopen the app.")
                            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 22).padding(.vertical, 12)
            }
            .scrollIndicators(.visible)
            .frame(minHeight: 0, maxHeight: .infinity)
            .id(state.showTools ? "tools" : state.alertsFirst ? "alerts" : state.fullControlFirst ? "control" : "screen")
            Divider()
            HStack {
                if !state.showTools {
                    Button("Check again", systemImage: "arrow.clockwise") { Task { await state.refresh() } }
                        .disabled(state.requesting != nil)
                }
                Spacer()
                Button("Done", action: close).keyboardShortcut(.defaultAction)
            }.padding(16)
        }
    }

    private var alerts: some View { permission(.notifications).cardStyle() }

    private var supervised: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Screen control").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                let count = state.screenGrantCount
                Label(count.map { "\($0) of 2 permissions" } ?? "Checking…",
                      systemImage: count == 2 ? "checkmark.circle.fill" : "lock.shield")
                    .foregroundStyle(count == 2 ? Color.teal : Color.secondary)
                    .font(.callout.weight(.medium))
            }
            displayOptions
            Label(state.helperMessage, systemImage: state.screenReady ? "checkmark.shield" : "info.circle")
                .font(.callout).fixedSize(horizontal: false, vertical: true)
            if let flags = state.helper {
                Text("Installed helper  ·  Screen \(flags.screenRecording ? "✓" : "off")  ·  Accessibility \(flags.accessibility ? "✓" : "off")  ·  Input \(flags.postEvent ? "✓" : "off")")
                    .foregroundStyle(.secondary).font(.callout)
            }
            installedCopy
            Divider()
            permission(.accessibility)
            Divider()
            permission(.screenRecording)
            Divider()
            VStack(alignment: .leading, spacing: 7) {
                if let count = state.setup?.screenAccounts {
                    Label(count == 0 ? "Screen requests are off." :
                          count == 1 ? "1 account can request a session." : "\(count) accounts can request a session.",
                          systemImage: "person.2")
                        .font(.callout.weight(.medium))
                }
                Text("In Constellation, choose who can ask to control this Mac. Granting macOS permissions alone never starts a session.")
                    .font(.callout).foregroundStyle(.secondary)
                Button("Review access in Constellation…") { navigate(.screen(.pool)) }
            }
        }.fixedSize(horizontal: false, vertical: true).cardStyle()
    }

    @ViewBuilder private var displayOptions: some View {
        let display = ShareDisplay.state()
        if display != .ready {
            Label(display.message, systemImage: "exclamationmark.triangle")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        if let setup = state.displaySetup {
            VStack(alignment: .leading, spacing: 7) {
                Label("Display options", systemImage: "display").font(.callout.weight(.medium))
                Text("Let approved connections wake a sleeping monitor while this Mac stays awake and unlocked.")
                    .font(.callout).foregroundStyle(.secondary)
                Button(setup.displayReady ? "Turn off display wake…" : "Keep display ready…") {
                    configureDisplay(.displayReady)
                }
                if setup.virtualDisplayAvailable {
                    Text(setup.virtualDisplayAutomatic ?
                         "Luma can add a virtual display automatically when no monitor is connected." :
                         "No monitor? Add an experimental virtual display and choose it as the main display in System Settings.")
                        .font(.callout).foregroundStyle(.secondary)
                    Button(setup.virtualDisplay ? "Remove virtual display…" : "Virtual display…") {
                        configureDisplay(.virtualDisplay)
                    }
                }
            }.disabled(state.requesting != nil || state.trustBusy)
        }
    }

    @ViewBuilder private var installedCopy: some View {
        if let count = state.screenGrantCount, count < 2 {
            DisclosureGroup("Already enabled in System Settings?") {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Reopen Luma and choose Check again. If a permission still shows as off, check that Settings lists this copy of Luma.")
                        .font(.callout).foregroundStyle(.secondary)
                    Button("Show this copy in Finder") {
                        NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
                    }
                }
            }
        }
    }

    @ViewBuilder private var trustedControls: some View {
        if let list = state.pairings {
            VStack(alignment: .leading, spacing: 10) {
                Label("Full control", systemImage: "person.badge.key.fill").font(.headline)
                Text("Trust a pairing to connect without approval each time. Everyone else needs a separate grant. Stop Sharing ends the current connection.")
                    .fixedSize(horizontal: false, vertical: true)
                if list.devices.isEmpty {
                    Text("Link your web workspace or a desktop on your own account first.")
                        .foregroundStyle(.secondary)
                }
                ForEach(list.devices) { device in
                    Divider()
                    HStack {
                        VStack(alignment: .leading) {
                            Text(device.name).fontWeight(.medium)
                            Text(device.detail + " · " +
                                 (device.trusted ? (device.agent ? "Full control + Agent" : "Full control") :
                                 (device.requests ?? list.requests) ? "Ask each time" : "Off"))
                                .font(.callout).foregroundStyle(.secondary)
                        }
                        Spacer()
                        // Luma's own work on the screen is a choice of its own, apart from full control.
                        if device.trusted {
                            Button(device.agent ? "Stop Luma on screen" : "Let Luma work on screen…") {
                                Task { await state.changeAgent(device) }
                            }.disabled(state.trustBusy || (!device.agent && !state.screenReady))
                        }
                        Button(device.trusted ? "Require approval" : state.screenReady ? "Allow full control…" : "Set up full control…") {
                            if device.trusted { Task { await state.changeTrust(device, agent: false) } }
                            else { state.choose(device) }
                        }.disabled(state.trustBusy)
                    }
                }
                ForEach(list.unverified ?? []) { link in
                    Divider()
                    VStack(alignment: .leading) {
                        Text(link.name).fontWeight(.medium)
                        Text("No full control: this browser link is not verified. Pair it again.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }
                if let hint = state.trustHint { Text(hint).font(.callout) }
            }.cardStyle()
        } else if state.fullControlFirst {
            Label("Waiting for pairings. Check again when Luma is running.", systemImage: "arrow.clockwise").cardStyle()
        }
    }

    private func fullControl(_ device: Hub.ScreenPairings.Device) -> some View {
        let current = state.pairings?.devices.contains(device) == true
        let ready = state.screenReady && current
        return VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 7) {
                Label("Full control · " + device.name, systemImage: "person.badge.key.fill")
                    .font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                Text(device.detail).font(.callout).foregroundStyle(.secondary)
                Text(ready ? "Step 2 of 2  ·  Review access and confirm on this Mac" :
                     "Step 1 of 2  ·  Allow screen and input access in macOS").foregroundStyle(.secondary)
                ProgressView(value: ready ? 1.0 : Double(state.screenGrantCount ?? 0) / 3)
            }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if !current {
                        Text("Waiting for the linked pairing. Check again or go back to select another device.")
                    } else if ready {
                        Label(state.helperMessage, systemImage: "checkmark.shield").foregroundStyle(.teal)
                        displayOptions
                        if device.requestId != nil {
                            Label("Allow this connection and future requests from this pairing.", systemImage: "display")
                                .font(.headline)
                        }
                        if device.platform == "coordinator" {
                            Text("Your linked coordinator and its signed-in owner workspace can see and control this unlocked Mac. Separate terminal grants stay unchanged.")
                        } else if device.platform == "web" {
                            Text("Every browser signed in to this linked portal account can view and control your unlocked Mac. This includes viewing and typing in existing tmux sessions, even when they’re off screen.")
                        } else {
                            Text("This paired computer can view and control your unlocked Mac, including Terminal.")
                        }
                        Text("Private windows and notifications are visible. Connections start without a prompt here. Stop Sharing ends a session. Choose Require approval to remove full control.")
                        Toggle("Also allow Luma to run reviewed steps and app tasks", isOn: $agentAccess)
                        if agentAccess {
                            Text("Luma can activate controls and send their names to the AI provider. The owner can also share screenshots for each task.")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                    } else {
                        Text("Your own pairings have full control once these are allowed.")
                        if state.grants[.accessibility] != .allowed { permission(.accessibility).cardStyle() }
                        if state.grants[.screenRecording] != .allowed { permission(.screenRecording).cardStyle() }
                        Label(state.helperMessage, systemImage: "info.circle")
                        if let hint = state.settingsHint { Text(hint) }
                        installedCopy
                    }
                    if let hint = state.trustHint { Text(hint).font(.callout) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
            }.scrollIndicators(.visible).id(ready)
            Divider()
            HStack {
                Button("Back") { state.fullControlFirst = true; state.configuring = nil }
                    .keyboardShortcut(.cancelAction)
                Spacer()
                if ready {
                    Button(device.requestId == nil ? "Confirm with macOS…" : "Connect and remember…") {
                        let agent = agentAccess
                        Task { await state.changeTrust(device, agent: agent) }
                    }.buttonStyle(.borderedProminent)
                } else {
                    Button("Check again", systemImage: "arrow.clockwise") { Task { await state.refresh() } }
                        .buttonStyle(.borderedProminent)
                }
            }.disabled(state.requesting != nil || state.trustBusy).padding(16)
        }.onAppear { agentAccess = false }
         .onChange(of: ready) { _, value in if !value { agentAccess = false } }
    }

    private var agentStatus: String {
        switch state.setup?.agent {
        case .ready: return "Agent is ready. Check provider details in Luma intelligence."
        case .local: return "Agent is ready with a local model."
        case .external: return "Agent is ready with an external provider."
        case .off: return "Agent is off or needs a provider."
        case nil: return "Check Luma intelligence for provider availability."
        }
    }

    private var tools: some View {
        Group {
            section("Luma intelligence", icon: "sparkles") {
                Text(agentStatus).font(.callout.weight(.medium))
                Text("Choose your own AI account, API connection or local model. Luma can use all available built-in tools. Optional MCP tools need your approval. Chat files and calculations work without screen sharing or Full Disk Access.")
                Text("Luma is free. No extra subscription. Your provider’s rates and limits still apply. External providers may receive prompts, recent messages and tool results.")
                    .font(.callout).foregroundStyle(.secondary)
                ViewThatFits(in: .horizontal) {
                    HStack { agentButtons }
                    VStack(alignment: .leading) { agentButtons }
                }
            }
            section("Connect another device", icon: "laptopcomputer.and.iphone") {
                Text("To let another computer control this Mac, add it here. To request control of another Mac, enter a pairing code from that Mac.")
                Text("macOS may request Local Network access when connecting over Wi-Fi.")
                    .font(.callout).foregroundStyle(.secondary)
                if #available(macOS 15, *) {
                    Text("Review it in System Settings → Privacy & Security → Local Network.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                HStack {
                    Button("Add a computer…") { navigate(.screen(.pair)) }
                    Button(state.setup?.linked == true ? "Manage connection…" : "I have a code…") {
                        navigate(.screen(.join))
                    }
                }
            }
            section("Clipboard history", icon: "doc.on.clipboard") {
                Text("Choose whether to share copied text or files with this account. Open Clipboard History and choose Manage to review automatic capture.")
                Button("Open Clipboard History") { navigate(.history) }
            }
        }.fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var agentButtons: some View {
        Button("Luma intelligence…") { navigate(.agentSetup) }
            .buttonStyle(.borderedProminent).tint(.teal)
        Button("AI provider settings…") { navigate(.screen(.settings)) }
    }

    private func section<Body: View>(_ title: String, icon: String, @ViewBuilder controls: () -> Body) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Label(title, systemImage: icon).font(.headline).accessibilityAddTraits(.isHeader)
            controls()
        }.cardStyle()
    }

    private func permission(_ permission: MacPermission) -> some View {
        let grant = state.grants[permission]
        let prompt = state.nextPrompt(permission)
        let allowed = grant == .allowed
        let waiting = state.requesting == permission
        let status = waiting ? "Requesting…" : grant == nil ? "Checking…" : allowed ? "Allowed" :
            grant == .windowsOnly ? "Arrange windows only" : grant == .denied ? "Denied" : "Not enabled"
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: permission.symbol).foregroundStyle(.teal).accessibilityHidden(true)
                Text(permission.title).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Label(status, systemImage: allowed ? "checkmark.circle.fill" : "lock")
                    .font(.caption.weight(.medium)).foregroundStyle(allowed ? Color.teal : Color.secondary)
            }
            Text(permission.explanation).fixedSize(horizontal: false, vertical: true)
            if grant == .windowsOnly {
                Text("Window arrangement is available. macOS still blocks remote clicks and typing.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if grant != nil && !allowed && prompt == nil && !waiting {
                Text("To enable this, open System Settings → " + permission.settingsPath + ".")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if let prompt {
                    Button(prompt.title) { Task { await state.request(permission, prompt: prompt) } }
                }
                Button("Open Settings…") { state.settings(permission) }
                    .accessibilityLabel("Open \(permission.title) settings")
            }.disabled(state.requesting != nil)
        }
    }
}

private extension View {
    func cardStyle() -> some View {
        self.padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(.primary.opacity(0.08)))
    }
}
