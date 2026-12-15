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
        case review, history, actions, schedules

        var arguments: [String: String] {
            switch self {
            case .screen(let screen): return ["kind": "screen", "routeName": screen.rawValue]
            case .review: return ["kind": "menu", "routeName": "lumaReview"]
            case .history: return ["kind": "menu", "routeName": "lumaHistory"]
            case .actions: return ["kind": "menu", "routeName": "lumaActions"]
            case .schedules: return ["kind": "menu", "routeName": "lumaSchedules"]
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
                            window.dispatchEvent(new Event(routeName))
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
