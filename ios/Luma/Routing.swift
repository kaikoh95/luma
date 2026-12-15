import Foundation

/// Only fixed screen names are public. Invitations stay inside the explicit pairing flow.
enum LumaURL: Equatable {
    enum Screen: String {
        case home, notes, goals, schedules, clipboard, devices, accounts, usage
    }

    enum Widget: String, CaseIterable {
        case compose, note, timer, inbox
    }

    case screen(Screen)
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
        let destination: Screen
        switch name {
        case "settings", "pair": destination = .devices
        default:
            guard let screen = Screen(rawValue: name) else { return nil }
            destination = screen
        }
        // The root displays PairingView when disconnected. Local notes remain available.
        self = .screen(paired || destination == .notes ? destination : .home)
    }
}
