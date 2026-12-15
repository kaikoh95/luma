import UserNotifications
import WebKit

@MainActor
final class TimerBridge: NSObject, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
    private var deadlines = [String: Double]()

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, LocalServer.owns(message.frameInfo.request.url),
              let body = message.body as? [String: Any],
              let id = body["id"] as? String, !id.isEmpty, id.utf8.count <= 128 else { return }
        let center = UNUserNotificationCenter.current()
        let key = "luma.timer." + id
        if body["cancel"] as? Bool == true {
            deadlines.removeValue(forKey: key)
            center.removePendingNotificationRequests(withIdentifiers: [key])
            return
        }
        let now = Date().timeIntervalSince1970
        deadlines = deadlines.filter { $0.value > now }
        guard let endsAt = body["endsAt"] as? Double else { return }
        let deadline = endsAt / 1000
        guard deadline > now, deadline <= now + 86401, deadlines[key] != deadline else { return }
        deadlines[key] = deadline
        Task { @MainActor in
            guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true,
                  self.deadlines[key] == deadline else { return }
            let content = UNMutableNotificationContent()
            content.title = "Time’s up"
            content.body = "Your Mac timer has finished."
            content.sound = .default
            let delay = max(1, deadline - Date().timeIntervalSince1970)
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
            let request = UNNotificationRequest(identifier: key, content: content, trigger: trigger)
            try? await center.add(request)
            if self.deadlines[key] == nil {
                center.removePendingNotificationRequests(withIdentifiers: [key])
            }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             willPresent notification: UNNotification,
                                             withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void) {
        completion([.banner, .sound])
    }
}
