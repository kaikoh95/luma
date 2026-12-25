import Foundation

/// Only fixed screen names are public. Invitations stay inside the explicit pairing flow.
enum LumaURL: Equatable {
    enum Screen: String {
        case home, workspace, notes, goals, schedules, clipboard, devices, accounts, usage
    }

    // Each destination is a fixed portal page. Never forward a URL supplied
    // by the caller, a note identifier or a query string into the web view.
    enum WorkspacePage: String, CaseIterable {
        case chat, chats, remotes, browsers = "remotes/browsers", desktops = "remotes/desktops", beams = "remotes/beams"
        case notes, newNote = "notes/new", goals, schedules, workflows, clipboard, universes, advanced
        case usage, settings, account, constellation, history, install

        var url: URL {
            PortalNavigation.home.appending(path: [.remotes, .browsers, .beams].contains(self) ? Self.desktops.rawValue : rawValue)
        }
    }

    enum Widget: String, CaseIterable {
        case compose, note, timer, inbox
    }

    case screen(Screen)
    case portal(WorkspacePage)
    case universeNode(String)
    case widget(Widget)

    init?(_ url: URL, paired: Bool) {
        // Compare the complete spelling, before decoding any path or query values.
        guard url.baseURL == nil else { return nil }
        let link = url.absoluteString
        if let widget = Widget.allCases.first(where: { link == "lumaquick://" + $0.rawValue }) {
            self = .widget(widget)
            return
        }
        let prefix = "luma://open/"
        guard link.hasPrefix(prefix) else { return nil }
        let name = String(link.dropFirst(prefix.count))
        let universe = "workspace/universes/"
        if name.hasPrefix(universe) {
            let node = String(name.dropFirst(universe.count))
            guard node == "system" || node == "intelligence" ||
                node.wholeMatch(of: /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/) != nil else { return nil }
            self = .universeNode(node)
            return
        }
        if name.hasPrefix("workspace/") {
            guard let page = WorkspacePage(rawValue: String(name.dropFirst("workspace/".count))) else { return nil }
            self = .portal(page)
            return
        }
        let destination: Screen
        switch name {
        case "settings", "pair": destination = .devices
        default:
            guard let screen = Screen(rawValue: name) else { return nil }
            destination = screen
        }
        // The root displays PairingView when disconnected. Local notes remain available.
        self = .screen(paired || destination == .notes || destination == .workspace ? destination : .home)
    }
}

// Native pairing and the web workspace have independent account lifetimes.
// Never forward a native invitation, login callback or credential to a browser.
enum PortalNavigation: Equatable {
    case workspace, account, provider, external, blocked
    static let home = URL(string: "https://luma.kaikoh.io/workspace")!

    static func destination(_ url: URL?) -> Self {
        guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "https", let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443 else { return .blocked }
        if host == home.host { return .workspace }
        if host == "kaikoh.io" { return .account }
        if host.wholeMatch(of: /[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.supabase\.co/) != nil {
            return parts.percentEncodedPath.hasPrefix("/auth/v1/") ? .provider : .blocked
        }
        return .external
    }
}
