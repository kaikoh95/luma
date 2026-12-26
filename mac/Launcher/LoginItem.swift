import AppKit
import ServiceManagement
import WebKit

// Whether macOS opens Luma at login.
@MainActor
final class LoginItem: ObservableObject {
    static let shared = LoginItem()

    @Published private(set) var word: String?
    // A press met macOS's refusal: the row says what to do until the word changes.
    @Published private(set) var asked = false
    private var read: ContinuousClock.Instant?

    init(word: String? = nil, asked: Bool = false) {
        self.word = word
        self.asked = asked
    }

    // Only the installed app may ask macOS: a copy elsewhere would register itself.
    nonisolated static func word(bundle: String, home: String, lumaHome: String?, helper: Bool,
                                 status: () -> SMAppService.Status) -> String? {
        guard lumaHome == nil,
              ["/Applications/", home + "/Applications/"].contains(where: { bundle.hasPrefix($0) }) else { return nil }
        if helper { return "helper" }
        switch status() {
        case .enabled: return "on"
        case .requiresApproval: return "approve"
        case .notRegistered, .notFound: return "off"
        @unknown default: return nil
        }
    }

    nonisolated static func launchedAtLogin(_ event: NSAppleEventDescriptor?) -> Bool {
        event?.eventID == AEEventID(kAEOpenApplication) &&
            event?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == OSType(keyAELaunchedAsLogInItem)
    }

    // At most one question to macOS in ten seconds, and in two while the person may be allowing Luma.
    func current() -> String? {
        let fresh = Duration.seconds(word == "approve" ? 2 : 10)
        if read.map({ ContinuousClock.now - $0 >= fresh }) ?? true { refresh() }
        return word
    }

    func refresh() {
        read = .now
        let home = NSHomeDirectory()
        let next = Self.word(bundle: Bundle.main.bundlePath, home: home,
            lumaHome: ProcessInfo.processInfo.environment["LUMA_HOME"],
            helper: FileManager.default.fileExists(atPath: home + "/Library/LaunchAgents/local.luma.mac.login.plist"),
            status: { SMAppService.mainApp.status })
        if word != next {
            word = next
            asked = false
        }
    }

    // An error changes nothing: the next word tells the truth.
    func set(_ on: Bool) {
        refresh()
        guard let word, word != "helper" else { return }
        if on { try? SMAppService.mainApp.register() } else { try? SMAppService.mainApp.unregister() }
        refresh()
    }

    // The switch of the Mac permissions window.
    func press(_ on: Bool) {
        if word != "approve" { set(on) }
        guard on, word == "approve" else { return }
        asked = true
        openSettings()
    }

    func forget() { asked = false }

    func openSettings() { SMAppService.openSystemSettingsLoginItems() }
}

// The app's own page asks for System Settings. A press from anywhere else opens nothing here.
@MainActor
final class LoginSettingsEntry: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaLogin", message.frameInfo.isMainFrame, let web = message.webView,
              web.window?.isKeyWindow == true, NSApp.isActive,
              PermissionGuide.canPublish(to: message.frameInfo.request.url),
              PermissionGuide.canPublish(to: web.url) else { return }
        LoginItem.shared.openSettings()
    }
}
