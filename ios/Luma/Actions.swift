import EventKit
@preconcurrency import UserNotifications

/// Status checks are passive. Only the request path can present a system prompt.
enum PhonePermission: Equatable {
    case ask, allowed, settings, restricted

    static func alerts(_ status: UNAuthorizationStatus) -> Self {
        switch status {
        case .notDetermined: return .ask
        case .authorized: return .allowed
        default: return .settings
        }
    }

    static func reminders(_ status: EKAuthorizationStatus) -> Self {
        switch status {
        case .notDetermined: return .ask
        case .fullAccess: return .allowed
        case .restricted: return .restricted
        default: return .settings
        }
    }

    func shouldPrompt(requested: Bool) -> Bool { requested && self == .ask }
}

struct PhoneInventory {
    let timers, reminders: PhonePermission
    let model: PhoneModel

    static func discover() async -> Self {
        #if os(iOS)
        return Self(timers: await PhoneFeature.timers.status(), reminders: await PhoneFeature.reminders.status(),
                    model: PhoneModel.current)
        #else
        return Self(timers: .ask, reminders: .ask, model: .unavailable)
        #endif
    }

    var capabilities: [String] {
        Command.capabilities.filter { action in
            switch action {
            case "timer": timers == .allowed || timers == .ask
            case "reminder": reminders == .allowed || reminders == .ask
            case "ask_ai": model == .ready
            default: true
            }
        }
    }
}

#if os(iOS)
import UIKit

@MainActor
enum PhoneFeature: CaseIterable {
    case timers, reminders

    func status() async -> PhonePermission {
        switch self {
        case .timers:
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            return .alerts(settings.authorizationStatus)
        case .reminders:
            return .reminders(EKEventStore.authorizationStatus(for: .reminder))
        }
    }

    func authorize(prompt: Bool, store: EKEventStore? = nil) async -> Bool {
        let current = await status()
        guard current.shouldPrompt(requested: prompt) else { return current == .allowed }
        guard UIApplication.shared.applicationState == .active else { return false }
        do {
            switch self {
            case .timers:
                return try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            case .reminders:
                let eventStore = store ?? EKEventStore()
                return try await eventStore.requestFullAccessToReminders()
            }
        } catch { return false }
    }
}

final class TimerNotifications: NSObject, UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
}

extension Command {
    @MainActor func run(approvedUntil: Int64? = nil, accountRun: Bool = false, save: (String) throws -> Void) async throws -> String {
        switch self {
        case .askAI(let prompt):
            let answer = try await PhoneModel.answer(prompt)
            let result = PhoneModel.bounded(answer)
            guard !result.isEmpty else { throw LumaError("Apple Intelligence returned no answer.") }
            return result
        case .note(let text):
            try save(text)
            return "Saved in Luma on this iPhone."
        case .clipboard(let value):
            UIPasteboard.general.setItems([["public.utf8-plain-text": value]], options: [.localOnly: true])
            return "Copied to this iPhone."
        case .timer(let seconds):
            let center = UNUserNotificationCenter.current()
            guard await PhoneFeature.timers.authorize(prompt: approvedUntil == nil || accountRun) else {
                throw LumaError("Allow timer notifications in Luma → Devices → iPhone access, or use Clock.")
            }
            if let approvedUntil {
                guard UIApplication.shared.applicationState == .active,
                      approvedUntil > Int64(Date.now.timeIntervalSince1970 * 1000) else {
                    throw LumaError("Approval expired. Keep Luma open while approving the timer.")
                }
            }
            let content = UNMutableNotificationContent()
            content.title = "Time’s up"
            content.body = "Your Luma countdown has finished."
            content.sound = .default
            content.userInfo = ["endsAt": Date.now.addingTimeInterval(TimeInterval(seconds)).timeIntervalSince1970]
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: TimeInterval(seconds), repeats: false)
            try await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: trigger))
            return "Scheduled a timer notification in \(seconds) seconds."
        case .open(let url), .maps(let url):
            guard await UIApplication.shared.open(url) else { throw LumaError("iOS couldn’t open this link.") }
            return "Handed the link to iOS."
        case .reminder(let title):
            let store = EKEventStore()
            guard await PhoneFeature.reminders.authorize(prompt: true, store: store) else {
                throw LumaError("Allow Reminders in Luma → Devices → iPhone access, or save a Luma note.")
            }
            if let approvedUntil {
                guard UIApplication.shared.applicationState == .active,
                      approvedUntil > Int64(Date.now.timeIntervalSince1970 * 1000) else {
                    throw LumaError("Approval expired. Check the reminder before retrying.")
                }
            }
            guard let calendar = store.defaultCalendarForNewReminders() else {
                throw LumaError("Choose a default list in Reminders first.")
            }
            let reminder = EKReminder(eventStore: store)
            reminder.calendar = calendar
            reminder.title = title
            try store.save(reminder, commit: true)
            return "Added to Reminders without a due date."
        }
    }
}
#endif
