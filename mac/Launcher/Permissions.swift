import AppKit
import ApplicationServices
import SwiftUI
import UserNotifications

enum MacPermission: CaseIterable, Hashable {
    case notifications, accessibility, screenRecording
    enum Grant { case available, allowed, denied }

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
    var requestTitle: String {
        switch self {
        case .notifications: return "Allow timer alerts…"
        case .accessibility: return "Request Accessibility…"
        case .screenRecording: return "Request Screen Recording…"
        }
    }
    var explanation: String {
        switch self {
        case .notifications:
            return "Get a sound and a banner when a Mac timer ends, even with the dashboard closed. Timers still run without alerts."
        case .accessibility:
            return "Arrange windows and send clicks or keystrokes in approved screen sessions. This gives Luma broad control over other apps."
        case .screenRecording:
            return "Show your main display in supervised sessions. You approve each session on this Mac and can stop sharing at any time."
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
        let request: (MacPermission) async -> Void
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
                    case .accessibility: return AXIsProcessTrusted() ? .allowed : .available
                    case .screenRecording: return CGPreflightScreenCaptureAccess() ? .allowed : .available
                    }
                },
                request: { permission in
                    switch permission {
                    case .notifications:
                        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                    case .accessibility:
                        let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                        _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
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
    @Published private(set) var requested = Set<MacPermission>()
    @Published private(set) var requesting: MacPermission?
    @Published private(set) var settingsHint: String?
    @Published var showTools = false
    var notificationAccessChanged: (() -> Void)?

    init(access: Access) { self.access = access }
    func shouldOffer(visible: Bool, active: Bool) -> Bool { visible && active && !access.seen() }
    func markSeen() { access.markSeen() }

    func refresh() async {
        revision += 1
        let current = revision
        var next = [MacPermission: MacPermission.Grant]()
        for p in MacPermission.allCases { next[p] = await access.check(p) }
        guard current == revision else { return }
        let newAlerts = next[.notifications] == .allowed && grants[.notifications] != .allowed
        grants = next
        requested = requested.filter { next[$0] != .allowed }
        if newAlerts { notificationAccessChanged?() }
    }

    func request(_ permission: MacPermission) async {
        guard requesting == nil, !requested.contains(permission) else { return }
        requesting = permission
        defer { requesting = nil }
        if await access.check(permission) == .available {
            requested.insert(permission)
            await access.request(permission)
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
            review: { [weak self] in self?.open() }, skip: { [weak self] in self?.dismissBanner() }))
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

    func open() {
        state.markSeen()
        state.showTools = false
        dismissBanner()
        if window == nil {
            let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 574, height: 668),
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
                     "Choose optional permissions and discover installed AI tools.").foregroundStyle(.secondary)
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
                        Text("All access is optional. You can change it here anytime.").foregroundStyle(.secondary)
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
                        ForEach(MacPermission.allCases, id: \.self) { permission in
                            card(permission)
                        }
                        Text(state.settingsHint ?? "If macOS asks you to restart Luma, quit and reopen the app.")
                            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }.padding(.horizontal, 22).padding(.vertical, 10)
            }.id(state.showTools)
            Divider()
            HStack {
                if !state.showTools {
                    Button("Check again", systemImage: "arrow.clockwise") { Task { await state.refresh() } }
                }
                Spacer()
                Button("Done", action: close).keyboardShortcut(.defaultAction)
            }.padding(16)
        }
    }

    private var tools: some View {
        Group {
            section("Models & Agent tools", icon: "sparkles") {
                Text("Explore Agent tools to find installed assistants, Ollama models and registered local MCP servers. Choose a provider and allow tools individually. Scanning installs nothing.")
                Text("External providers may receive prompts, recent messages and tool results. Charges may apply.")
                    .font(.callout).foregroundStyle(.secondary)
                HStack {
                    Button("Explore Agent tools…") { navigate(.agentSetup) }
                        .buttonStyle(.borderedProminent).tint(.teal)
                    Button("AI provider settings…") { navigate(.screen(.settings)) }
                }
            }
            section("Connect another device", icon: "laptopcomputer.and.iphone") {
                Text("Use a private invitation for each device. macOS may request Local Network access when connecting over Wi-Fi.")
                if #available(macOS 15, *) {
                    Text("Review it in System Settings → Privacy & Security → Local Network.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Button("Pair a device…") { navigate(.screen(.pair)) }
            }
            section("Clipboard history", icon: "doc.on.clipboard") {
                Text("Choose whether to share copied text or files with this account. Open Clipboard History and choose Manage to review automatic capture.")
                Button("Open Clipboard History") { navigate(.history) }
            }
        }.fixedSize(horizontal: false, vertical: true)
    }

    private func section<Body: View>(_ title: String, icon: String, @ViewBuilder controls: () -> Body) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Label(title, systemImage: icon).font(.headline).accessibilityAddTraits(.isHeader)
            controls()
        }.cardStyle()
    }

    private func card(_ permission: MacPermission) -> some View {
        let grant = state.grants[permission]
        let prompted = state.requested.contains(permission)
        let allowed = grant == .allowed
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: permission.symbol).foregroundStyle(.teal).accessibilityHidden(true)
                Text(permission.title).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Label(allowed ? "Allowed" : grant == nil ? "Checking" : "Not enabled",
                      systemImage: allowed ? "checkmark.circle.fill" : "lock")
                    .font(.caption.weight(.medium)).foregroundStyle(allowed ? Color.teal : Color.secondary)
            }
            Text(permission.explanation).fixedSize(horizontal: false, vertical: true)
            if !allowed && (prompted || grant == .denied) {
                Text("To enable this, open System Settings → " + permission.settingsPath + ".")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if grant == .available && !prompted {
                    Button(permission.requestTitle) { Task { await state.request(permission) } }
                }
                Button("Open Settings…") { state.settings(permission) }
                    .accessibilityLabel("Open \(permission.title) settings")
            }.disabled(state.requesting != nil)
        }.cardStyle()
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
