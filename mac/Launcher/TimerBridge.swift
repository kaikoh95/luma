import UserNotifications
import WebKit

@MainActor
final class TimerBridge: NSObject, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
    struct Delivery {
        let allowed: () async -> Bool
        let schedule: (String, Double) async throws -> Void
        let cancel: (String) -> Void

        static var system: Delivery {
            Delivery(allowed: {
                let info = await UNUserNotificationCenter.current().notificationSettings()
                return info.authorizationStatus == .authorized || info.authorizationStatus == .provisional
            }, schedule: { key, deadline in
                let content = UNMutableNotificationContent()
                content.title = "Time’s up"
                content.body = "Your Mac timer has finished."
                content.sound = .default
                let delay = max(1, deadline - Date().timeIntervalSince1970)
                let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
                let request = UNNotificationRequest(identifier: key, content: content, trigger: trigger)
                try await UNUserNotificationCenter.current().add(request)
            }, cancel: { key in
                UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [key])
            })
        }
    }

    private let delivery: Delivery
    private var deadlines = [String: Double]()
    private var scheduled = [String: Double]()
    var offerAlerts: (() -> Void)?
    /// A notice of a program that asks was pressed.
    var openAsk: (() -> Void)?

    init(delivery: Delivery = .system) { self.delivery = delivery }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, LocalServer.owns(message.frameInfo.request.url),
              let body = message.body as? [String: Any], let id = body["id"] as? String,
              !id.isEmpty, id.utf8.count <= 128 else { return }
        if body["cancel"] as? Bool == true { cancel(id) }
        else if let endsAt = body["endsAt"] as? Double { track(id, deadline: endsAt / 1000) }
    }

    func cancel(_ id: String) {
        let key = "luma.timer." + id
        deadlines.removeValue(forKey: key)
        scheduled.removeValue(forKey: key)
        delivery.cancel(key)
    }

    func track(_ id: String, deadline: Double) {
        let key = "luma.timer." + id
        let now = Date().timeIntervalSince1970
        guard deadline > now, deadline <= now + 86401, deadlines[key] != deadline else { return }
        deadlines[key] = deadline
        refresh()
    }

    // A restored or paired timer must never raise an OS permission dialog.
    // Recheck active timers when the person opts in or returns from Settings.
    func refresh() {
        guard !deadlines.isEmpty else { return }
        Task { @MainActor in await deliver() }
    }

    func deliver() async {
        let now = Date().timeIntervalSince1970
        deadlines = deadlines.filter { $0.value > now }
        scheduled = scheduled.filter { deadlines[$0.key] == $0.value }
        guard scheduled.count != deadlines.count else { return }
        guard await delivery.allowed() else {
            if !deadlines.isEmpty { offerAlerts?() }
            return
        }
        for (key, deadline) in deadlines where deadlines[key] == deadline && scheduled[key] != deadline {
            guard deadline > Date().timeIntervalSince1970 else { continue }
            scheduled[key] = deadline
            do {
                try await delivery.schedule(key, deadline)
                if deadlines[key] == nil { delivery.cancel(key) }
            } catch {
                if scheduled[key] == deadline { scheduled.removeValue(forKey: key) }
            }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             willPresent notification: UNNotification,
                                             withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void) {
        completion([.banner, .sound])
    }

    static let askNotice = "luma.ask-program."

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             didReceive response: UNNotificationResponse,
                                             withCompletionHandler completion: @escaping () -> Void) {
        let identifier = response.notification.request.identifier
        if identifier.hasPrefix("luma.ask-program.") {
            Task { @MainActor in self.openAsk?() }
        }
        completion()
    }
}
