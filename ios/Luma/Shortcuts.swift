import AppIntents
import Observation

// Intent and composer run in the same app process. Drafts never cross the network until sent.
@Observable @MainActor
final class ShortcutDraft {
    static let shared = ShortcutDraft()
    var text: String?
}

struct PrepareRequest: AppIntent {
    static let title: LocalizedStringResource = "Prepare a Luma request"
    static let description = IntentDescription("Open Luma with a draft. Choose a device and tap Send to continue.")
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground }
    static var openAppWhenRun: Bool { true }

    @Parameter(title: "Request", requestValueDialog: "What would you like Luma to do?")
    var request: String

    @MainActor
    func perform() async throws -> some IntentResult {
        ShortcutDraft.shared.text = request
        return .result()
    }
}

struct LumaShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: PrepareRequest(),
                    phrases: ["Prepare a request in \(.applicationName)", "Ask \(.applicationName)"],
                    shortTitle: "Prepare request",
                    systemImageName: "sparkle")
    }
}
