import Foundation

// Use simulated grants, clocks and delivery. These tests never contact the OS
// permission services, change preferences or schedule a real notification.
@main
@MainActor
struct PermissionTests {
    static func main() async {
        var seen = false
        var checks: [MacPermission] = []
        var prompts: [MacPermission] = []
        var panes: [MacPermission] = []
        var grants = [MacPermission: MacPermission.Grant]()
        var alertChanges = 0
        let effects = PermissionGuideState.Access(
            seen: { seen }, markSeen: { seen = true },
            check: { value in checks.append(value); return grants[value] ?? .available },
            request: { value in
                prompts.append(value)
                if value == .notifications { grants[value] = .allowed }
            },
            settings: { value in panes.append(value); return value == .accessibility }
        )
        let state = PermissionGuideState(access: effects)
        precondition(!state.shouldOffer(visible: false, active: true))
        precondition(!state.shouldOffer(visible: true, active: false))
        precondition(state.shouldOffer(visible: true, active: true))
        state.markSeen()
        let restart = PermissionGuideState(access: effects)
        restart.notificationAccessChanged = { alertChanges += 1 }
        precondition(!restart.shouldOffer(visible: true, active: true))
        precondition(checks.isEmpty && prompts.isEmpty && panes.isEmpty)

        await restart.refresh()
        precondition(checks == [.notifications, .accessibility, .screenRecording])
        precondition(prompts.isEmpty && panes.isEmpty && restart.grants.values.allSatisfy { $0 == .available })
        precondition(MacPermission.allCases.allSatisfy { $0.settingsURL.scheme == "x-apple.systempreferences" })

        await restart.request(.accessibility)
        await restart.request(.accessibility)
        precondition(prompts == [.accessibility] && restart.grants[.accessibility] == .available)
        precondition(restart.requested == [.accessibility])
        grants[.accessibility] = .allowed
        await restart.refresh()
        precondition(restart.grants[.accessibility] == .allowed && restart.requested.isEmpty)
        await restart.request(.accessibility)
        precondition(prompts == [.accessibility])
        restart.settings(.screenRecording)
        precondition(panes == [.screenRecording] && restart.settingsHint != nil)
        precondition(prompts == [.accessibility])
        restart.settings(.accessibility)
        precondition(panes == [.screenRecording, .accessibility] && restart.settingsHint == nil)
        await restart.request(.screenRecording)
        precondition(prompts == [.accessibility, .screenRecording])
        grants = [.screenRecording: .allowed, .notifications: .denied]
        await restart.refresh()
        precondition(restart.grants[.screenRecording] == .allowed && restart.requested.isEmpty)
        precondition(restart.grants[.accessibility] == .available)
        await restart.request(.notifications)
        precondition(prompts == [.accessibility, .screenRecording] && alertChanges == 0)
        grants.removeValue(forKey: .notifications)
        await restart.request(.notifications)
        await restart.request(.notifications)
        await restart.refresh()
        precondition(prompts == [.accessibility, .screenRecording, .notifications] && alertChanges == 1)
        await timers()
        print("Passed simulated Mac permissions, onboarding, explicit requests, revocation and timer delivery.")
    }

    static func timers() async {
        var granted = false, scheduled = [String](), cancelled = [String]()
        var offers = 0
        let bridge = TimerBridge(delivery: .init(
            allowed: { granted },
            schedule: { key, _ in scheduled.append(key) },
            cancel: { key in cancelled.append(key) }
        ))
        bridge.offerAlerts = { offers += 1 }
        let now = Date().timeIntervalSince1970
        bridge.track("expired", deadline: now - 1)
        bridge.track("out-of-range", deadline: now + 100000)
        await bridge.deliver()
        precondition(offers == 0)
        bridge.track("active", deadline: now + 180)
        bridge.track("cancelled", deadline: now + 60)
        await bridge.deliver()
        precondition(scheduled.isEmpty && offers > 0)
        bridge.cancel("cancelled")
        granted = true
        await bridge.deliver()
        bridge.track("active", deadline: now + 180)
        await bridge.deliver()
        precondition(scheduled == ["luma.timer.active"])
        bridge.cancel("active")
        precondition(cancelled == ["luma.timer.cancelled", "luma.timer.active"])
        await bridge.deliver()
        precondition(scheduled.count == 1)
    }
}
