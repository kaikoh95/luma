import Foundation
import ServiceManagement

// Use simulated grants, clocks and delivery. These tests never contact the OS
// permission services, change preferences or schedule a real notification.
@main
@MainActor
struct PermissionTests {
    // The word alone: nothing here asks macOS.
    static func loginWord() {
        func word(_ status: SMAppService.Status, bundle: String = "/Applications/Luma.app",
                  lumaHome: String? = nil, helper: Bool = false) -> String? {
            LoginItem.word(bundle: bundle, home: "/Users/someone", lumaHome: lumaHome, helper: helper,
                           status: { status })
        }
        precondition(word(.enabled) == "on" && word(.requiresApproval) == "approve")
        precondition(word(.notRegistered) == "off" && word(.notFound) == "off")
        precondition(word(.enabled, helper: true) == "helper")
        precondition(word(.enabled, bundle: "/Users/someone/Applications/Luma.app") == "on")
        precondition(word(.enabled, bundle: "/Users/someone/Downloads/Luma.app") == nil)
        precondition(word(.enabled, lumaHome: "/tmp/made-up") == nil)
        precondition(!LoginItem.launchedAtLogin(nil))
    }

    static func main() async {
        windowPlacement()
        loginWord()
        await updateReminders()
        await dashboardReview()
        displaySetup()
        var seen: PermissionGuideState.Review?
        var checks: [MacPermission] = []
        var prompts: [MacPermission.Prompt] = []
        var panes: [MacPermission] = []
        var grants = [MacPermission: MacPermission.Grant]()
        var alertChanges = 0
        let effects = PermissionGuideState.Access(
            previous: { seen }, remember: { seen = $0 },
            check: { value in checks.append(value); return grants[value] ?? .available },
            request: { value in
                prompts.append(value)
                if value == .notifications { grants[.notifications] = .allowed }
            },
            settings: { value in panes.append(value); return value == .accessibility }
        )
        let restart = PermissionGuideState(access: effects)
        restart.notificationAccessChanged = { alertChanges += 1 }
        precondition(!restart.shouldOffer(visible: true, active: true))
        precondition(restart.screenGrantCount == nil && restart.nextPrompt(.accessibility) == nil)
        await restart.request(.accessibility, prompt: .accessibility)
        precondition(checks.isEmpty && prompts.isEmpty && panes.isEmpty)

        await restart.refresh()
        precondition(checks == [.notifications, .accessibility, .screenRecording])
        precondition(prompts.isEmpty && panes.isEmpty && restart.grants.values.allSatisfy { $0 == .available })
        precondition(MacPermission.allCases.allSatisfy { $0.settingsURL.scheme == "x-apple.systempreferences" })
        precondition(restart.screenGrantCount == 0)

        // Opening setup works before any permission is granted. Never
        // select a replacement pairing or implicitly trust a group.
        let web = Hub.ScreenPairings.Device(id: "web", name: "Workspace", platform: "web", trusted: false)
        let mac = Hub.ScreenPairings.Device(id: "mac", name: "Laptop", platform: "macos", trusted: false)
        restart.prepareControl(true)
        restart.updatePairings(.init(devices: [web], requests: true))
        precondition(restart.configuring == web && !restart.screenReady && prompts.isEmpty)
        restart.updatePairings(.init(devices: [mac], requests: true))
        precondition(restart.configuring == nil && restart.trustHint != nil)
        restart.prepareControl(true)
        restart.updatePairings(.init(devices: [web, mac], requests: false))
        precondition(restart.configuring == nil)
        let requesting = Hub.ScreenPairings.Device(id: "linked:studio", name: "Studio", platform: "coordinator",
            trusted: false, requestId: "pending-request")
        restart.prepareControl(true)
        restart.updatePairings(.init(devices: [web, requesting, mac], requests: true))
        precondition(restart.configuring == requesting && prompts.isEmpty)
        restart.updatePairings(.init(devices: [web, mac], requests: false))
        precondition(restart.configuring == nil && restart.trustHint != nil)
        restart.choose(web)
        precondition(restart.configuring == web)
        // A new pairing is opened by its own id, also where another row has the same name.
        let old = Hub.ScreenPairings.Device(id: "old-web", name: "Luma web account", platform: "web",
            trusted: false, kind: "workspace")
        let new = Hub.ScreenPairings.Device(id: "new-web", name: "Luma web account", platform: "web",
            trusted: false, kind: "workspace", paired: "2026-12-25T10:00:00.000Z")
        restart.prepareControl(true, device: "new-web")
        restart.updatePairings(.init(devices: [old, new], requests: true))
        precondition(restart.configuring == new && prompts.isEmpty)
        restart.prepareControl(true, device: "gone")
        restart.updatePairings(.init(devices: [old], requests: true))
        precondition(restart.configuring == nil)
        precondition(old.detail == "This workspace" && new.detail.hasPrefix("This workspace · paired "))
        restart.prepareControl(false)
        precondition(restart.configuring == nil && !restart.fullControlFirst)
        // Do not silently change the requested prompt if Settings changed
        // between reading the explanation and clicking the native button.
        grants[.accessibility] = .windowsOnly
        await restart.request(.accessibility, prompt: .accessibility)
        precondition(prompts.isEmpty && restart.nextPrompt(.accessibility) == .input)
        precondition(restart.screenGrantCount == 0)
        await restart.request(.accessibility, prompt: .input)
        await restart.request(.accessibility, prompt: .input)
        precondition(prompts == [.input] && restart.nextPrompt(.accessibility) == nil)
        grants[.accessibility] = .available
        await restart.refresh()
        await restart.request(.accessibility, prompt: .accessibility)
        await restart.request(.accessibility, prompt: .accessibility)
        precondition(prompts == [.input, .accessibility] && restart.grants[.accessibility] == .available)
        precondition(restart.nextPrompt(.accessibility) == nil)
        grants[.accessibility] = .allowed
        await restart.refresh()
        precondition(restart.grants[.accessibility] == .allowed && restart.screenGrantCount == 1)
        await restart.request(.accessibility, prompt: .accessibility)
        precondition(prompts == [.input, .accessibility])
        restart.settings(.screenRecording)
        precondition(panes == [.screenRecording] && restart.settingsHint != nil)
        precondition(prompts == [.input, .accessibility])
        restart.settings(.accessibility)
        precondition(panes == [.screenRecording, .accessibility] && restart.settingsHint == nil)
        await restart.request(.screenRecording, prompt: .screenRecording)
        precondition(prompts == [.input, .accessibility, .screenRecording])
        grants[.screenRecording] = .allowed
        await restart.refresh()
        precondition(restart.screenGrantCount == 2)
        precondition(!restart.screenReady && restart.helperMessage.contains("unavailable"))
        restart.probe = { Hub.ScreenPermissions(screenRecording: false, accessibility: true, postEvent: true) }
        await restart.refresh()
        precondition(!restart.screenReady && restart.helperMessage.contains("refresh the helper"))
        restart.probe = { Hub.ScreenPermissions(screenRecording: true, accessibility: true, postEvent: true) }
        await restart.refresh()
        precondition(restart.screenReady && restart.helperMessage.contains("have screen"))
        restart.probe = { throw StartupError("unavailable") }
        await restart.refresh()
        precondition(!restart.screenReady && restart.helper == nil)
        grants = [.screenRecording: .allowed, .notifications: .denied]
        await restart.refresh()
        precondition(restart.grants[.screenRecording] == .allowed && restart.screenGrantCount == 1)
        precondition(restart.grants[.accessibility] == .available && restart.nextPrompt(.accessibility) == nil)
        await restart.request(.notifications, prompt: .notifications)
        precondition(prompts == [.input, .accessibility, .screenRecording] && alertChanges == 0)
        grants.removeValue(forKey: .notifications)
        await restart.refresh()
        await restart.request(.notifications, prompt: .notifications)
        await restart.request(.notifications, prompt: .notifications)
        await restart.refresh()
        precondition(prompts == [.input, .accessibility, .screenRecording, .notifications] && alertChanges == 1)
        setupStatus(restart)
        await timers()
        print("Passed simulated Mac permissions, display setup, explicit requests, revocation and timer delivery.")
    }

    static func displaySetup() {
        let local = LocalServer.origin
        let advanced = local.appendingPathComponent("advanced")
        let linked = local.appendingPathComponent("linked/advanced")
        for action in [DisplaySetup.Action.displayReady, .virtualDisplay] {
            let name = action.rawValue
            precondition(DisplaySetupEntry.action(name, frame: local, page: advanced, main: true) == action)
            precondition(DisplaySetupEntry.action(name, frame: local, page: local, main: false) == nil)
            for other in [linked, local.appendingPathComponent("linked"), local.appendingPathComponent("install"),
                          URL(string: "https://example.org/advanced"), nil] {
                precondition(DisplaySetupEntry.action(name, frame: local, page: other, main: true) == nil)
                precondition(DisplaySetupEntry.action(name, frame: other, page: local, main: true) == nil)
            }
        }
        for invalid: Any in ["open", "fullControl", "displayReady ", "automatic", true,
                             ["displayReady": true], ["virtualDisplay"], NSNull()] {
            precondition(DisplaySetupEntry.action(invalid, frame: local, page: local, main: true) == nil)
        }
        let unsupported = DisplaySetup(displayReady: true, virtualDisplay: false,
                                       virtualDisplayAvailable: false, virtualDisplayAutomatic: false)
        precondition(unsupported.dashboard == ["displayReady": true, "virtualDisplay": false,
                                              "virtualDisplayAvailable": false, "virtualDisplayAutomatic": false])
        precondition(unsupported.virtualDisplayReport == "unsupported")
        for enabled in [false, true] {
            for automatic in [false, true] {
                let setup = DisplaySetup(displayReady: false, virtualDisplay: enabled,
                                         virtualDisplayAvailable: true, virtualDisplayAutomatic: automatic)
                let expected = (enabled ? "1" : "0") + (automatic ? "-auto" : "-manual")
                precondition(setup.virtualDisplayReport == expected)
            }
        }
        let owner = Hub.ScreenPairings.Device(id: "device", name: "Paired", platform: "web", trusted: false)
        for granted in [false, true] {
            precondition(!DisplaySetup.eligible(granted: granted, pairings: nil))
            for requests in [false, true] {
                for devices in [[], [owner]] {
                    let list = Hub.ScreenPairings(devices: devices, requests: requests)
                    let eligible = DisplaySetup.eligible(granted: granted, pairings: list)
                    precondition(eligible == (granted && requests && !devices.isEmpty))
                    precondition(DisplaySetup.keepReady(preference: nil, eligible: eligible) == eligible)
                    precondition(!DisplaySetup.keepReady(preference: false, eligible: eligible))
                    precondition(DisplaySetup.keepReady(preference: true, eligible: eligible))
                }
            }
        }
        let setup = Hub.SetupStatus(screenAccounts: 1, agent: nil, linked: false)
        var status: Hub.Status = (0, false, setup, 0, 0, [])
        precondition(DisplaySetup.canPrepare(status))
        for change: (inout Hub.Status) -> Void in [
            { $0.pending = 1 }, { $0.sharing = true }, { $0.working = 1 }, { $0.waiting = 1 },
            { $0.setup.screenRequest = "request" }, { $0.setup.trustedSession = "approved" },
            { $0.setup.screenPaired = false }
        ] {
            status = (0, false, setup, 0, 0, [])
            change(&status)
            precondition(!DisplaySetup.canPrepare(status))
        }
    }

    static func dashboardReview() async {
        precondition(PermissionGuide.canPublish(to: LocalServer.origin))
        precondition(PermissionGuide.canPublish(to: LocalServer.origin.appendingPathComponent("overview")))
        for path in ["linked", "linked/overview", "install/windows"] {
            precondition(!PermissionGuide.canPublish(to: LocalServer.origin.appendingPathComponent(path)))
        }
        precondition(!PermissionGuide.canPublish(to: URL(string: "https://example.org/overview")))
        precondition(!PermissionGuide.canPublish(to: nil))

        var grants: [MacPermission: MacPermission.Grant] = [.notifications: .denied]
        var saved: PermissionGuideState.Review?
        var results = [String]()
        var probes = 0
        var helper: Hub.ScreenPermissions?
        let state = PermissionGuideState(access: .init(
            previous: { saved }, remember: { saved = $0 },
            check: { grants[$0] ?? .available },
            request: { _ in preconditionFailure("No prompts during dashboard review") },
            settings: { _ in preconditionFailure("No Settings during dashboard review") }
        ))
        state.probe = {
            probes += 1
            guard let helper else { throw StartupError("Unavailable") }
            return helper
        }
        state.didReview = { results.append($0) }
        precondition(state.permissionReviewReport == "unknown")
        func check(_ expected: String) async {
            let count = results.count
            await state.refresh()
            precondition(state.permissionReviewReport == expected)
            precondition(results.count == count + 1 && results.last == expected && probes == results.count)
        }
        await check("both")
        grants[.accessibility] = .allowed
        await check("screenRecording")
        grants[.screenRecording] = .allowed
        grants[.accessibility] = .denied
        await check("accessibility")
        grants[.accessibility] = .windowsOnly
        await check("input")
        grants[.accessibility] = .allowed
        await check("unknown")
        precondition(saved == nil)
        helper = .init(screenRecording: true, accessibility: true, postEvent: false)
        await check("helper")
        helper = .init(screenRecording: true, accessibility: true, postEvent: true)
        await check("reviewed")
        precondition(saved == .reviewed) // Timer alerts are optional.
        await check("reviewed") // A reload needs the same status again.
        helper = nil
        await check("unknown")
        precondition(saved == .reviewed)
        grants[.screenRecording] = .denied
        await check("screenRecording")
    }

    static func updateReminders() async {
        typealias Review = PermissionGuideState.Review
        precondition(Review.previouslyReviewed(["LumaSetupReviewed.42": false, "LumaSetupReviewed.58": true]))
        precondition(!Review.previouslyReviewed(["LumaSetupReviewed.57": false, "Other.1": true]))
        var previous: Review?
        var grants = [MacPermission: MacPermission.Grant]()
        let access = PermissionGuideState.Access(
            previous: { previous }, remember: { previous = $0 },
            check: { grants[$0] ?? .available },
            request: { _ in preconditionFailure("A preflight must not request access") },
            settings: { _ in preconditionFailure("A preflight must not open System Settings") }
        )
        let state = PermissionGuideState(access: access)
        precondition(!state.shouldOffer(visible: true, active: true))
        await state.refresh()
        precondition(!state.shouldOffer(visible: false, active: true))
        precondition(!state.shouldOffer(visible: true, active: false))
        precondition(state.shouldOffer(visible: true, active: true))
        state.markSeen()
        precondition(previous == .both)
        let next = PermissionGuideState(access: access)
        func check(_ expected: Bool, requests: Bool = true) async {
            await next.refresh()
            next.updatePairings(.init(devices: [], requests: requests))
            precondition(next.shouldOffer(visible: true, active: true) == expected)
        }
        await check(false) // New build, same missing permissions.
        grants[.accessibility] = .allowed
        await check(false, requests: false)
        await check(true)
        next.markSeen()
        precondition(previous == .screenRecording)
        await check(false)
        grants[.screenRecording] = .allowed
        await check(false) // No result from the helper yet.
        precondition(!next.screenReady && previous == .screenRecording)
        next.probe = { .init(screenRecording: true, accessibility: true, postEvent: true) }
        await check(false)
        precondition(next.screenReady && previous == .reviewed)
        previous = nil
        await check(false) // An updated installer should stay quiet even without a review flag.
        precondition(previous == .reviewed)
        next.probe = { .init(screenRecording: true, accessibility: true, postEvent: false) }
        await check(true)
        precondition(!next.screenReady && next.helperMessage.contains("refresh the helper"))
        next.markSeen()
        await check(false)
        next.probe = { .init(screenRecording: true, accessibility: true, postEvent: true) }
        await check(false)
        grants[.screenRecording] = .available // A genuine loss warrants another reminder.
        await check(true)
        precondition(!next.screenReady)
    }

    static func windowPlacement() {
        let screen = NSRect(x: 0, y: 0, width: 1512, height: 858)
        let main = NSRect(x: 8, y: 8, width: 1496, height: 842)
        let expected = NSRect(x: 453, y: 8, width: 606, height: 842)
        precondition(PermissionGuide.placement(for: main, visible: screen, width: 606) == expected)
        let smaller = NSRect(x: 70, y: 42, width: 900, height: 622)
        let resized = PermissionGuide.placement(for: smaller, visible: screen, width: 540)
        precondition(resized.height == smaller.height && resized.maxY == smaller.maxY)
        precondition(resized.midX == smaller.midX && resized.width == 540)
        let second = NSRect(x: -1350, y: 74, width: 1280, height: 700)
        for origin in [NSPoint(x: -1600, y: 300), NSPoint(x: -300, y: -200)] {
            let host = NSRect(origin: origin, size: main.size)
            let setup = PermissionGuide.placement(for: host, visible: second, width: 606)
            precondition(second.contains(setup) && setup.height == second.height && setup.width == 606)
        }
    }

    static func setupStatus(_ state: PermissionGuideState) {
        func status(_ json: String) -> Hub.Status { try! Hub.decodeStatus(Data(json.utf8)) }
        let paired = status(#"{"pending":0,"sharing":false,"screenAccounts":1,"screenPaired":true,"linked":false,"working":0,"waiting":0}"#)
        let unpaired = status(#"{"pending":0,"sharing":false,"screenAccounts":1,"screenPaired":false,"linked":false,"working":0,"waiting":0}"#)
        precondition(paired.setup.screenPaired == true && unpaired.setup.screenPaired == false)
        precondition(DisplaySetup.accessChanged(from: paired.setup, to: unpaired.setup))
        precondition(DisplaySetup.accessChanged(from: unpaired.setup, to: paired.setup))
        var requested = paired.setup
        requested.screenRequest = "incoming"
        precondition(!DisplaySetup.accessChanged(from: paired.setup, to: requested))
        let pending = status("""
            {"jobs":[{"target":"mac","status":"pending"},{"target":"peer","status":"pending"}],
             "assistance":{"available":true,"accounts":["a","b"],"session":{"active":false}},
             "agent":{"enabled":true,"external":true},"linkedMac":{"pending":3}}
            """)
        precondition(pending.pending == 5 && !pending.sharing)
        state.updateSetup(pending.setup)
        precondition(state.setup == Hub.SetupStatus(screenAccounts: 2, agent: .external, linked: true))
        let sharing = status("""
            {"jobs":[],"assistance":{"available":true,"accounts":["a"],"session":{"active":true}},
             "agent":{"enabled":true,"external":false}}
            """)
        precondition(sharing.pending == 0 && sharing.sharing)
        state.updateSetup(sharing.setup)
        precondition(state.setup == Hub.SetupStatus(screenAccounts: 1, agent: .local, linked: false))
        let idle = status("""
            {"jobs":[],"assistance":{"available":true,"accounts":[]},"agent":{"enabled":false}}
            """)
        precondition(idle.setup == Hub.SetupStatus(screenAccounts: 0, agent: .off, linked: false))
        precondition(status(#"{"jobs":[],"agent":{"enabled":true}}"#).setup.agent == .ready)
        precondition(status(#"{"jobs":[]}"#).setup == Hub.SetupStatus(screenAccounts: nil, agent: nil, linked: false))
        state.updateSetup(nil)
        precondition(state.setup == nil)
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
