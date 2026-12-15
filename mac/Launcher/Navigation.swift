import WebKit

/// AppKit may deliver a URL before either the window or the local hub exists.
/// Retain only the latest screen, never the inbound URL or any of its contents.
@MainActor
final class DashboardNavigation {
    enum Screen: String, CaseIterable {
        case home, pool, goals, clipboard, schedules, activity, notes, accounts, usage, settings, install, tailscale, pair, join

        init?(url: URL) {
            // Match the canonical spelling before decoding. No credentials, ports,
            // encoded characters, parameters, fragments or pairing links.
            let prefix = "luma://open/"
            let raw = url.absoluteString
            guard raw.hasPrefix(prefix) else { return nil }
            self.init(rawValue: String(raw.dropFirst(prefix.count)))
        }
    }

    enum Destination {
        case screen(Screen)
        case review, history, actions, schedules, agentSetup

        var arguments: [String: String] {
            switch self {
            case .screen(let screen): return ["kind": "screen", "routeName": screen.rawValue]
            case .review: return ["kind": "menu", "routeName": "lumaReview"]
            case .history: return ["kind": "menu", "routeName": "lumaHistory"]
            case .actions: return ["kind": "menu", "routeName": "lumaActions"]
            case .schedules: return ["kind": "menu", "routeName": "lumaSchedules"]
            case .agentSetup: return ["kind": "menu", "routeName": "lumaAgentSetup"]
            }
        }
    }

    static func isDashboard(_ url: URL?) -> Bool {
        guard LocalServer.owns(url), let path = url?.path else { return false }
        if LocalServer.linked(url) { return true }
        if path == "/" || path == "/setup" || path == "/setup/tailscale" { return true }
        return Screen.allCases.contains { $0 != .install && path == "/" + $0.rawValue }
    }

    private weak var dashboard: WKWebView?
    private var pending: Destination?
    private var delivery: Task<Void, Never>?

    func request(_ destination: Destination) {
        pending = destination
        deliver()
    }

    func detach() {
        delivery?.cancel()
        dashboard = nil
    }

    func attach(_ view: WKWebView) {
        dashboard = view
        deliver()
    }

    private func deliver() {
        delivery?.cancel()
        guard let dashboard, let pending else { return }
        delivery = Task { [weak self, weak dashboard] in
            // didFinish can precede completion of the dashboard's initial fetch.
            // Check and invoke in one turn to avoid racing module initialization.
            var delay: UInt64 = 50_000_000
            while !Task.isCancelled, let dashboard, Self.isDashboard(dashboard.url) {
                do {
                    let result = try await dashboard.callAsyncJavaScript("""
                        if (kind === 'menu') {
                            if (routeName === 'lumaAgentSetup' && typeof window.lumaNavigate !== 'function') return false
                            window.dispatchEvent(new CustomEvent(routeName))
                        } else {
                            if (typeof window.lumaNavigate !== 'function') return false
                            window.lumaNavigate(routeName)
                        }
                        return true
                        """, arguments: pending.arguments, contentWorld: .page)
                    guard !Task.isCancelled else { return }
                    if result as? Bool == true {
                        self?.pending = nil
                        return
                    }
                    try await Task.sleep(nanoseconds: delay)
                    delay = min(delay * 2, 1_000_000_000)
                } catch {
                    // A reload will attach a fresh dashboard and retry the pending screen.
                    return
                }
            }
        }
    }
}

/// This bridge can reveal the guide. Only its native buttons request access.
@MainActor
final class PermissionEntry: NSObject, WKScriptMessageHandler {
    private let show: () -> Void
    init(show: @escaping () -> Void) { self.show = show }

    static func accepts(_ body: Any, frame: URL?, page: URL?, main: Bool) -> Bool {
        main && body as? String == "open" &&
            DashboardNavigation.isDashboard(frame) && !LocalServer.linked(frame) &&
            DashboardNavigation.isDashboard(page) && !LocalServer.linked(page)
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaPermissions", let web = message.webView,
              web.window?.isKeyWindow == true, NSApp.isActive,
              Self.accepts(message.body, frame: message.frameInfo.request.url,
                           page: web.url, main: message.frameInfo.isMainFrame) else { return }
        show()
    }
}

@MainActor
enum ChatFilePicker {
    static func allows(frame: URL?, page: URL?, main: Bool) -> Bool {
        main && DashboardNavigation.isDashboard(frame) && DashboardNavigation.isDashboard(page)
            && !LocalServer.linked(frame) && !LocalServer.linked(page)
    }

    static func isDocument(_ url: URL) -> Bool {
        guard url.isFileURL, ["txt", "md", "csv", "json"].contains(url.pathExtension.lowercased()),
              let file = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .isAliasFileKey])
        else { return false }
        return file.isRegularFile == true && file.isSymbolicLink != true && file.isAliasFile != true
    }
}
