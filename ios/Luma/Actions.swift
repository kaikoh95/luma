import EventKit
import UIKit
import UserNotifications

final class TimerNotifications: NSObject, UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
}

extension Command {
    @MainActor func run(approvedUntil: Int64? = nil, accountRun: Bool = false, save: (String) throws -> Void) async throws -> String {
        switch self {
        case .note(let text):
            try save(text)
            return "Saved in Luma on this iPhone."
        case .clipboard(let value):
            UIPasteboard.general.setItems([["public.utf8-plain-text": value]], options: [.localOnly: true])
            return "Copied to this iPhone."
        case .timer(let seconds):
            let center = UNUserNotificationCenter.current()
            if let approvedUntil {
                var settings = await center.notificationSettings()
                if accountRun && settings.authorizationStatus == .notDetermined {
                    _ = try await center.requestAuthorization(options: [.alert, .sound])
                    settings = await center.notificationSettings()
                }
                guard settings.authorizationStatus == .authorized,
                      UIApplication.shared.applicationState == .active,
                      approvedUntil > Int64(Date.now.timeIntervalSince1970 * 1000) else {
                    throw LumaError("Timer unavailable. Allow notifications and keep Luma open during approval.")
                }
            } else if try await !center.requestAuthorization(options: [.alert, .sound]) {
                throw LumaError("Allow Luma notifications in Settings to use timers.")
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
            guard try await store.requestFullAccessToReminders() else {
                throw LumaError("Allow Luma access to Reminders in Settings.")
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
