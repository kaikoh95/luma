// Isolate the onboarding state machine from AppKit, preferences and real grants.
@main
@MainActor
struct PermissionTests {
    static func main() {
        var seen = false
        var checks: [MacPermission] = []
        var prompts: [MacPermission] = []
        var panes: [MacPermission] = []
        var grants: Set<MacPermission> = []
        let effects = PermissionGuideState.Access(
            seen: { seen }, markSeen: { seen = true },
            check: { value in checks.append(value); return grants.contains(value) },
            request: { prompts.append($0) },
            settings: { value in panes.append(value); return value == .accessibility }
        )
        let state = PermissionGuideState(access: effects)
        precondition(!state.shouldOffer(visible: false, active: true))
        precondition(!state.shouldOffer(visible: true, active: false))
        precondition(state.shouldOffer(visible: true, active: true))
        state.markSeen()
        let restart = PermissionGuideState(access: effects)
        precondition(!restart.shouldOffer(visible: true, active: true))
        precondition(checks.isEmpty && prompts.isEmpty && panes.isEmpty)

        restart.refresh()
        precondition(checks == [.accessibility, .screenRecording])
        precondition(prompts.isEmpty && panes.isEmpty && restart.allowed.isEmpty)

        restart.request(.accessibility)
        precondition(prompts == [.accessibility] && restart.allowed.isEmpty)
        precondition(restart.requested == [.accessibility])
        grants.insert(.accessibility)
        restart.refresh()
        precondition(restart.allowed == [.accessibility] && restart.requested.isEmpty)
        restart.request(.accessibility)
        precondition(prompts == [.accessibility])
        restart.settings(.screenRecording)
        precondition(panes == [.screenRecording] && restart.settingsHint != nil)
        precondition(prompts == [.accessibility])
        restart.settings(.accessibility)
        precondition(panes == [.screenRecording, .accessibility] && restart.settingsHint == nil)
        restart.request(.screenRecording)
        precondition(prompts == [.accessibility, .screenRecording])
        grants = [.screenRecording]
        restart.refresh()
        precondition(restart.allowed == [.screenRecording] && restart.requested.isEmpty)
        print("Passed simulated Mac permissions, first launch, skip, restart, requests, settings and refreshed grants.")
    }
}
