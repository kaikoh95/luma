import AppKit
import ApplicationServices
import SwiftUI

enum MacPermission: CaseIterable, Hashable {
    case accessibility, screenRecording

    var title: String { self == .accessibility ? "Accessibility" : "Screen Recording" }
    var settingsName: String { self == .accessibility ? "Accessibility" : "Screen & System Audio Recording" }
    var symbol: String { self == .accessibility ? "macwindow.on.rectangle" : "display" }
    var explanation: String {
        switch self {
        case .accessibility:
            return "Lets Luma arrange windows and send clicks or keystrokes in approved screen sessions. macOS gives this permission broad control over other apps."
        case .screenRecording:
            return "Lets Luma show your main display during supervised screen sessions. You still approve each session on this Mac and can stop sharing at any time."
        }
    }
}

// No system prompt, preflight or settings change on construction. The dashboard
// and remote clients have no bridge to the permission request buttons.
@MainActor
final class PermissionGuideState: ObservableObject {
    struct Access {
        let seen: () -> Bool
        let markSeen: () -> Void
        let check: (MacPermission) -> Bool
        let request: (MacPermission) -> Void
        let settings: (MacPermission) -> Bool

        @MainActor static var system: Access {
            let key = "LumaDidOfferMacPermissions"
            return Access(
                seen: { UserDefaults.standard.bool(forKey: key) },
                markSeen: { UserDefaults.standard.set(true, forKey: key) },
                check: { permission in
                    switch permission {
                    case .accessibility: return AXIsProcessTrusted()
                    case .screenRecording: return CGPreflightScreenCaptureAccess()
                    }
                },
                request: { permission in
                    switch permission {
                    case .accessibility:
                        let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                        _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
                    case .screenRecording:
                        _ = CGRequestScreenCaptureAccess()
                    }
                },
                settings: { permission in
                    let pane = permission == .accessibility ? "Accessibility" : "ScreenCapture"
                    guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_" + pane)
                    else { return false }
                    return NSWorkspace.shared.open(url)
                }
            )
        }
    }

    private let access: Access
    @Published private(set) var allowed = Set<MacPermission>()
    @Published private(set) var requested = Set<MacPermission>()
    @Published private(set) var settingsHint: String?

    init(access: Access) { self.access = access }
    func shouldOffer(visible: Bool, active: Bool) -> Bool { visible && active && !access.seen() }
    func markSeen() { access.markSeen() }

    func refresh() {
        allowed = Set(MacPermission.allCases.filter { access.check($0) })
        requested.subtract(allowed)
    }

    func request(_ permission: MacPermission) {
        guard !access.check(permission) else { refresh(); return }
        requested.insert(permission)
        access.request(permission)
        // Accessibility prompts finish asynchronously. Report only preflight
        // results, including after the user returns from System Settings.
        refresh()
    }

    func settings(_ permission: MacPermission) {
        settingsHint = access.settings(permission) ? nil :
            "Open System Settings → Privacy & Security → " + permission.settingsName + "."
    }
}

@MainActor
final class PermissionGuide {
    private let state = PermissionGuideState(access: .system)
    private weak var dashboard: NSWindow?
    private var banner: NSTitlebarAccessoryViewController?
    private var window: NSWindow?

    func offerIfNeeded(on dashboard: NSWindow) {
        guard banner == nil, state.shouldOffer(visible: dashboard.isVisible && !dashboard.isMiniaturized,
                                              active: NSApp.isActive) else { return }
        let strip = NSHostingView(rootView: PermissionBanner(
            review: { [weak self] in self?.open() }, skip: { [weak self] in self?.dismissBanner() }))
        strip.sizingOptions = []
        strip.frame = NSRect(x: 0, y: 0, width: dashboard.contentLayoutRect.width, height: 64)
        let item = NSTitlebarAccessoryViewController()
        item.layoutAttribute = .bottom
        item.automaticallyAdjustsSize = false
        item.view = strip
        self.dashboard = dashboard
        banner = item
        dashboard.addTitlebarAccessoryViewController(item)
        state.markSeen()
    }

    private func dismissBanner() {
        if let dashboard, let index = dashboard.titlebarAccessoryViewControllers.firstIndex(where: { $0 === banner }) {
            dashboard.removeTitlebarAccessoryViewController(at: index)
        }
        banner = nil
        dashboard = nil
    }

    func refreshIfVisible() {
        if window?.isVisible == true { state.refresh() }
    }

    func open() {
        state.markSeen()
        dismissBanner()
        state.refresh()
        if window == nil {
            let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 525, height: 565),
                                 styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                 backing: .buffered, defer: false)
            panel.title = "Mac permissions"
            panel.isReleasedWhenClosed = false
            panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            panel.contentMinSize = NSSize(width: 430, height: 340)
            panel.contentView = NSHostingView(rootView: PermissionPanel(state: state) { [weak panel] in
                panel?.close()
            })
            panel.center()
            window = panel
        }
        if window?.isMiniaturized == true { window?.deminiaturize(nil) }
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }
}

private struct PermissionBanner: View {
    var review: () -> Void
    var skip: () -> Void

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: "hand.raised.fill")
                .font(.title2).foregroundStyle(.teal).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text("Optional Mac permissions").font(.headline)
                Text("Set up window controls and supervised screen sharing.").foregroundStyle(.secondary)
            }
            Spacer()
            Button("Skip", action: skip)
            Button("Review permissions…", action: review).buttonStyle(.borderedProminent).tint(.teal)
        }
        .padding(.horizontal, 22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.teal.opacity(0.07))
    }
}

private struct PermissionPanel: View {
    @ObservedObject var state: PermissionGuideState
    var close: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 12) {
                        Image(nsImage: NSApp.applicationIconImage)
                            .resizable().frame(width: 48, height: 48).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Choose what Luma can do").font(.title2.weight(.semibold))
                                .accessibilityAddTraits(.isHeader)
                            Text("Both permissions are optional. You can change them later.")
                                .foregroundStyle(.secondary)
                        }
                    }
                    ForEach(MacPermission.allCases, id: \.self) { permission in
                        card(permission)
                    }
                    Text(state.settingsHint ?? "In System Settings → Privacy & Security, turn on Luma for the features you want. If macOS asks, quit and reopen Luma.")
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                .padding(22)
            }
            Divider()
            HStack {
                Button("Check again", systemImage: "arrow.clockwise") { state.refresh() }
                Spacer()
                Button("Done", action: close).keyboardShortcut(.defaultAction)
            }.padding(16)
        }
    }

    private func card(_ permission: MacPermission) -> some View {
        let granted = state.allowed.contains(permission)
        let prompted = state.requested.contains(permission)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Image(systemName: permission.symbol).foregroundStyle(.teal).accessibilityHidden(true)
                Text(permission.title).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Label(granted ? "Allowed" : "Not enabled", systemImage: granted ? "checkmark.circle.fill" : "lock")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(granted ? Color.teal : Color.secondary)
            }
            Text(permission.explanation).fixedSize(horizontal: false, vertical: true)
            if prompted && !granted {
                Text("If no prompt appears, select “\(permission.settingsName)” in Privacy & Security and enable Luma.")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if !granted && !prompted {
                    Button("Request access…") { state.request(permission) }
                        .accessibilityLabel("Request \(permission.title) access")
                }
                Button("Open Settings…") { state.settings(permission) }
                    .accessibilityLabel("Open \(permission.title) settings")
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(.primary.opacity(0.08)))
    }
}
