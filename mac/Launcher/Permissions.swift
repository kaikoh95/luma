import AppKit
import ApplicationServices
import SwiftUI
import UserNotifications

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

// No OS checks or requests during construction or banner presentation. The
// dashboard can open this guide, but only native buttons request permissions.
@MainActor
final class PermissionGuideState: ObservableObject {
    struct Access {
        let seen: () -> Bool
        let markSeen: () -> Void
        let check: (MacPermission) async -> MacPermission.Grant
        let request: (MacPermission.Prompt) async -> Void
        let settings: (MacPermission) -> Bool

        @MainActor static var system: Access {
            let key = "LumaDidOfferMacPermissions"
            return Access(
                seen: { UserDefaults.standard.bool(forKey: key) },
                markSeen: { UserDefaults.standard.set(true, forKey: key) },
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

    private let access: Access
    private var revision = 0
    @Published private(set) var grants = [MacPermission: MacPermission.Grant]()
    @Published private var requested = Set<MacPermission.Prompt>()
    @Published private(set) var requesting: MacPermission?
    @Published private(set) var settingsHint: String?
    @Published private(set) var setup: Hub.SetupStatus?
    @Published var showTools = false
    @Published var alertsFirst = false
    var notificationAccessChanged: (() -> Void)?

    init(access: Access) { self.access = access }
    func shouldOffer(visible: Bool, active: Bool) -> Bool { visible && active && !access.seen() }
    func markSeen() { access.markSeen() }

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
        guard current == revision else { return }
        let newAlerts = next[.notifications] == .allowed && grants[.notifications] != .allowed
        grants = next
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
final class PermissionGuide {
    private let state = PermissionGuideState(access: .system)
    private weak var dashboard: NSWindow?
    private var banner: NSTitlebarAccessoryViewController?
    private var window: NSWindow?
    private var offeredAlerts = false
    var navigate: ((DashboardNavigation.Destination) -> Void)?
    var notificationAccessChanged: (() -> Void)? {
        didSet { state.notificationAccessChanged = notificationAccessChanged }
    }
    var isVisible: Bool { window?.isVisible == true }
    func updateSetup(_ status: Hub.SetupStatus?) { state.updateSetup(status) }

    func offerIfNeeded(on dashboard: NSWindow) {
        guard banner == nil, state.shouldOffer(visible: dashboard.isVisible && !dashboard.isMiniaturized,
                                              active: NSApp.isActive) else { return }
        showBanner(on: dashboard, alerts: false)
        state.markSeen()
    }

    func offerAlerts(on dashboard: NSWindow) {
        guard !offeredAlerts, banner == nil, !isVisible, NSApp.isActive, dashboard.isKeyWindow,
              !state.shouldOffer(visible: true, active: true) else { return }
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
        self.dashboard = dashboard
        banner = item
        dashboard.addTitlebarAccessoryViewController(item)
    }

    private func dismissBanner() {
        if let dashboard, let index = dashboard.titlebarAccessoryViewControllers.firstIndex(where: { $0 === banner }) {
            dashboard.removeTitlebarAccessoryViewController(at: index)
        }
        banner = nil
        dashboard = nil
    }

    func refreshIfVisible() {
        if isVisible { Task { await state.refresh() } }
    }

    func open(alertsFirst: Bool = false) {
        state.markSeen()
        state.alertsFirst = alertsFirst
        state.showTools = false
        dismissBanner()
        if window == nil {
            let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 606, height: 716),
                                 styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                 backing: .buffered, defer: false)
            panel.title = "Mac permissions & setup"
            panel.isReleasedWhenClosed = false
            panel.isRestorable = false
            panel.tabbingMode = .disallowed
            panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            panel.contentMinSize = NSSize(width: 440, height: 370)
            panel.contentView = NSHostingView(rootView: PermissionPanel(state: state,
                navigate: { [weak self, weak panel] destination in
                    panel?.close()
                    self?.navigate?(destination)
                }, close: { [weak panel] in panel?.close() }))
            panel.center()
            window = panel
        }
        if NSApp.isHidden { NSApp.unhideWithoutActivation() }
        if window?.isMiniaturized == true { window?.deminiaturize(nil) }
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
                Text(alerts ? "Want a timer alert?" : "Set up Luma on this Mac").font(.headline)
                Text(alerts ? "You can turn on notifications for active timers." :
                     "Review screen control, Agent tools and timer alerts. All are optional.").foregroundStyle(.secondary)
            }
            Spacer()
            Button("Not now", action: skip)
            Button(alerts ? "Review alerts…" : "Review setup…", action: review)
                .buttonStyle(.borderedProminent).tint(.teal)
        }
        .padding(.horizontal, 22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.teal.opacity(0.07))
    }
}

private struct PermissionPanel: View {
    @ObservedObject var state: PermissionGuideState
    var navigate: (DashboardNavigation.Destination) -> Void
    var close: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 16) {
                HStack(spacing: 12) {
                    Image(nsImage: NSApp.applicationIconImage)
                        .resizable().frame(width: 50, height: 50).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Choose what Luma can do").font(.title2.weight(.semibold))
                            .accessibilityAddTraits(.isHeader)
                        Text("All access is optional. Reopen this guide from Luma → Mac permissions.")
                            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer()
                }
                Picker("Setup", selection: $state.showTools) {
                    Text("Mac permissions").tag(false)
                    Text("AI & devices").tag(true)
                }.labelsHidden().pickerStyle(.segmented)
            }
            .padding(.horizontal, 22).padding(.top, 16).padding(.bottom, 6)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if state.showTools {
                        tools
                    } else {
                        if state.alertsFirst { alerts }
                        supervised
                        if !state.alertsFirst { alerts }
                        Text(state.settingsHint ?? "If macOS asks you to restart Luma, quit and reopen the app.")
                            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }.padding(.horizontal, 22).padding(.vertical, 10)
            }.id(state.showTools ? "tools" : state.alertsFirst ? "alerts" : "screen")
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
                Text("Supervised screen control").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                let count = state.screenGrantCount
                Label(count.map { "\($0) of 2 permissions" } ?? "Checking…",
                      systemImage: count == 2 ? "checkmark.circle.fill" : "lock.shield")
                    .foregroundStyle(count == 2 ? Color.teal : Color.secondary)
                    .font(.callout.weight(.medium))
            }
            Text("You approve each session on this Mac for up to five minutes. You decide separately whether to allow reviewed Agent steps. Use Stop Sharing to end a session early.")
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
                Text("In Accounts, choose who can ask to control this Mac. Granting macOS permissions alone never starts a session.")
                    .font(.callout).foregroundStyle(.secondary)
                Button("Review access in Accounts…") { navigate(.screen(.accounts)) }
            }
        }.fixedSize(horizontal: false, vertical: true).cardStyle()
    }

    private var agentStatus: String {
        switch state.setup?.agent {
        case .ready: return "Agent is ready. Check provider details in Agent settings."
        case .local: return "Agent is ready with a local model."
        case .external: return "Agent is ready with an external provider."
        case .off: return "Agent is off or needs a provider."
        case nil: return "Check Agent settings for provider availability."
        }
    }

    private var tools: some View {
        Group {
            section("Models & Agent tools", icon: "sparkles") {
                Text(agentStatus).font(.callout.weight(.medium))
                Text("Choose an installed assistant or a model. Agent can use all available built-in tools. Optional MCP tools need your approval. Chat files and calculations work without screen sharing or Full Disk Access.")
                Text("External providers may receive prompts, recent messages and tool results. Charges may apply.")
                    .font(.callout).foregroundStyle(.secondary)
                ViewThatFits(in: .horizontal) {
                    HStack { agentButtons }
                    VStack(alignment: .leading) { agentButtons }
                }
            }
            section("Connect another device", icon: "laptopcomputer.and.iphone") {
                Text("To control this Mac, pair the other device here. To ask for another Mac’s screen, join its coordinator using a private invitation from that Mac.")
                Text("macOS may request Local Network access when connecting over Wi-Fi.")
                    .font(.callout).foregroundStyle(.secondary)
                if #available(macOS 15, *) {
                    Text("Review it in System Settings → Privacy & Security → Local Network.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                HStack {
                    Button("Pair a device…") { navigate(.screen(.pair)) }
                    Button(state.setup?.linked == true ? "Review linked pool…" : "Join a coordinator…") {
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
        Button("Explore Agent tools…") { navigate(.agentSetup) }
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
