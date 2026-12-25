import AppKit

// Test the revocation policy without a GUI, console queries, a running
// coordinator, real screen changes, or permission requests.
@main
enum AssistIndicatorTests {
    @MainActor static func holdingPower() async throws {
        var starts = 0, ends = 0
        let power = SharingPower(lifetime:.milliseconds(80)) { flags,reason in
            precondition(flags == [.idleSystemSleepDisabled] && !flags.contains(.idleDisplaySleepDisabled))
            precondition(starts == ends && !reason.isEmpty)
            starts += 1
            return { ends += 1 }
        }
        let all = Hub.ScreenPermissions(screenRecording:true,accessibility:true,postEvent:true)
        func live(_ id:String = "first") { power.confirm(id,active:true,visible:true,grants:all) }
        live()
        precondition(!power.enabled && !power.holding && starts == 0)
        power.setEnabled(true)
        precondition(!power.holding)
        power.confirm("first",active:false,visible:true,grants:all)
        power.confirm("first",active:true,visible:false,grants:all)
        power.confirm("first",active:true,visible:true,grants:nil)
        power.confirm("first",active:true,visible:true,grants:all,requestedAt:.now - .seconds(2))
        precondition(!power.holding && starts == 0)
        for missing in 0...2 {
            live()
            live()
            precondition(power.holding && starts == ends+1)
            power.confirm("first",active:true,visible:true,grants:.init(
                screenRecording:missing != 0,accessibility:missing != 1,postEvent:missing != 2))
            precondition(!power.holding && starts == ends)
        }
        live()
        live("second")
        precondition(power.holding && starts == 5 && ends == 4)
        power.setEnabled(false)
        precondition(!power.holding && ends == 5)
        power.setEnabled(true)
        live()
        power.clear()
        power.clear()
        precondition(ends == 6)
        live()
        let until = ContinuousClock.now + .seconds(2)
        while power.holding && ContinuousClock.now < until { try await Task.sleep(for:.milliseconds(10)) }
        precondition(!power.holding && starts == 7 && ends == 7)
        print("PASS Screen power · local opt-in, fresh session, visible Stop, permissions, expiry and no display wake assertion")
    }

    @MainActor static func displayPower() async throws {
        var starts = 0, ends = 0, holds = 0, releases = 0
        let power = SharingDisplayPower(lifetime:.milliseconds(80),wake:{
            starts += 1
            return { ends += 1 }
        },hold:{
            holds += 1
            return { releases += 1 }
        })
        let all = Hub.ScreenPermissions(screenRecording:true,accessibility:true,postEvent:true)
        func authorized(_ id:String = "first") -> Bool {
            power.prepare(session:id,approvedID:id,unlocked:true,display:.asleep)
        }
        func live() { power.confirm(session:"first",active:true,visible:true,grants:all) }
        precondition(!power.enabled && !authorized())
        live()
        power.setEnabled(true)
        precondition(!authorized(""))
        for approval in [nil,"other"] {
            precondition(!power.prepare(session:"first",approvedID:approval,unlocked:true,display:.asleep))
        }
        precondition(!power.prepare(session:"first",approvedID:"first",unlocked:false,display:.asleep))
        for state in [ShareDisplay.missing, .locked, .inactive, .capture, .ready] {
            precondition(!power.prepare(session:"first",approvedID:"first",unlocked:true,display:state))
        }
        precondition(starts == 0 && holds == 0)
        precondition(authorized() && !authorized())
        power.finishWake()
        power.clear()
        precondition(!authorized() && starts == 1 && ends == 1)
        power.confirm(session:"first",active:false,visible:true,grants:all)
        power.confirm(session:"first",active:true,visible:false,grants:all)
        power.confirm(session:"first",active:true,visible:true,grants:nil)
        power.confirm(session:"first",active:true,visible:true,grants:all,requestedAt:.now - .seconds(2))
        precondition(holds == 0 && !power.holding)
        for missing in 0...2 {
            live()
            live()
            precondition(power.holding && holds == releases + 1 && !authorized("second"))
            power.confirm(session:"first",active:true,visible:true,grants:.init(
                screenRecording:missing != 0,accessibility:missing != 1,postEvent:missing != 2))
            precondition(!power.holding && holds == releases)
        }
        precondition(authorized("second"))
        power.setEnabled(false)
        precondition(starts == 2 && ends == 2)
        power.setEnabled(true)
        live()
        power.setEnabled(false)
        precondition(!power.holding && holds == releases)
        power.setEnabled(true)
        live()
        let deadline = ContinuousClock.now + .seconds(2)
        while power.holding && ContinuousClock.now < deadline { try await Task.sleep(for:.milliseconds(10)) }
        precondition(!power.holding && holds == releases)
        var presence = AssistPresence()
        precondition(presence.canPrepare("old") && !presence.canPrepare(""))
        _ = presence.observe(sharing:true,session:"old",available:true)
        precondition(!presence.canPrepare("new"))
        presence.interrupt(.display)
        precondition(!presence.canPrepare("new"))
        presence.returned(.display)
        precondition(!presence.canPrepare("new"))
        _ = presence.observe(sharing:false,session:nil,available:true)
        precondition(!presence.canPrepare("old") && presence.canPrepare("new"))
        print("PASS Display readiness · opt-in, exact grant, lock, idle state, one wake, visible Stop, expiry and release")
    }

    @MainActor static func stopPlacement() {
        let display = CGRect(x:0,y:0,width:1512,height:982)
        let safeArea = CGRect(x:848,y:950,width:664,height:32)
        let button = CGRect(x:902,y:949,width:118,height:33)
        func visible(_ frame: CGRect, menu: Bool = true, exposed: Bool = true) -> Bool {
            AssistIndicator.stopExposed(frame:frame,display:display,rightArea:safeArea,
                                        menuVisible:menu,unobscured:exposed)
        }
        precondition(visible(button))
        precondition(!visible(button,menu:false) && !visible(button,exposed:false))
        precondition(!visible(button.offsetBy(dx:-80,dy:0))) // under the notch
        precondition(!visible(button.offsetBy(dx:500,dy:0))) // clipped
        precondition(!visible(button.offsetBy(dx:0,dy:-24))) // below the menu bar
        precondition(!visible(button.offsetBy(dx:0,dy:10))) // hidden menu bar
        precondition(!visible(CGRect(x:0,y:-33,width:118,height:33))) // initial position
        precondition(!visible(.zero))
        precondition(AssistIndicator.stopExposed(frame:button,display:display,rightArea:nil,
                                                 menuVisible:true,unobscured:true))
        print("PASS Menu bar Stop Sharing · visible placement, notch, overflow and menu bar hiding")
    }

    @MainActor static func oneSign() {
        let cases: [(AssistSign,[String],[String])] = [
            (AssistSign(sharing:true),["Stop Sharing"],["sharing"]),
            (AssistSign(recording:true),["Stop Recording"],["recording"]),
            (AssistSign(sharing:true,recording:true),["Stop Sharing","Stop Recording"],["sharing","recording"])
        ]
        for (sign,menu,words) in cases {
            precondition(sign.active && sign.title.isEmpty && AssistSign.length == NSStatusItem.squareLength)
            precondition(sign.stops.map(\.rawValue) == menu && words.allSatisfy(sign.label.contains))
        }
        precondition(!AssistSign(sharing:true).label.contains("recording"))
        precondition(!AssistSign(recording:true).label.contains("sharing"))
        precondition(!AssistSign().active && AssistSign().stops.isEmpty)
        print("sharing, recording and both: one sign of the width of an icon, with a label and a menu that name which")
    }

    @MainActor static func exposedStop() {
        let display = CGRect(x:0,y:0,width:1512,height:982)
        let safeArea = CGRect(x:848,y:950,width:664,height:32)
        let sign = CGRect(x:1200,y:949,width:24,height:33)
        let parked = CGRect(x:0,y:-33,width:24,height:33)
        func ends(_ frame: CGRect, menu: Bool = true, clear: Bool = true, settling: Bool = false) -> Bool {
            AssistIndicator.shareMustEnd(available:true,settling:settling,exposed:AssistIndicator.stopExposed(
                frame:frame,display:display,rightArea:safeArea,menuVisible:menu,unobscured:clear))
        }
        precondition(!ends(sign))
        precondition(ends(sign.offsetBy(dx:-400,dy:0))) // a notch: the sign lies under it
        precondition(ends(sign,menu:false) && ends(sign.offsetBy(dx:0,dy:33))) // a full screen: the bar is away
        precondition(ends(parked) && ends(.zero) && ends(sign,clear:false)) // a full bar: no room for the sign
        // A place that comes back: the bar parks a new sign off the screen while it settles.
        precondition(!ends(parked,settling:true) && !ends(sign))
        precondition(AssistIndicator.shareMustEnd(available:false,settling:true,exposed:true))
        // The floating Stop Sharing panel stands in for a sign that is away. With neither, the share ends.
        precondition(!AssistIndicator.shareMustEnd(available:true,settling:false,exposed:false,panel:true))
        precondition(AssistIndicator.shareMustEnd(available:true,settling:false,exposed:false,panel:false))
        precondition(AssistIndicator.shareMustEnd(available:false,settling:false,exposed:false,panel:true))
        print("the check of an exposed Stop with made-up places: a notch, a full screen and a full bar each end the share where no Stop can be reached. A place that comes back does not")
    }

    @MainActor static func stopWords() {
        for sign in [AssistSign(sharing:true), AssistSign(sharing:true,recording:true)] {
            precondition(sign.stops.contains { $0.rawValue == "Stop Sharing" } && sign.label.contains("Stop Sharing"))
            precondition(!sign.title.contains("Stop Sharing") && sign.title.isEmpty)
        }
        print("the words Stop Sharing stand in the menu and for a screen reader, and not in the bar")
    }

    @MainActor static func main() async throws {
        // A locked Mac with a dark display is locked: the browser shows the unlock, not a sleeping display.
        precondition(ShareDisplay.blocked(display: .asleep, console: .locked) == .locked)
        precondition(ShareDisplay.blocked(display: .asleep, console: nil) == .asleep)
        precondition(ShareDisplay.blocked(display: .ready, console: .consoleUnavailable) == .consoleUnavailable)
        stopPlacement()
        oneSign()
        exposedStop()
        stopWords()
        try await holdingPower()
        try await displayPower()
        for reason in [AssistPresence.Reason.console, .sleep, .display, .protection] {
            var policy = AssistPresence()
            precondition(policy.observe(sharing: false, session: "first", available: true) == .show)
            precondition(policy.observe(sharing: true, session: "first", available: true) == .show)
            policy.interrupt(reason)
            precondition(policy.trusted == nil && policy.needsIdle)
            precondition(policy.observe(sharing: true, session: "first", available: true) == .stop)
            policy.returned(reason)
            // An unanswered request that arrived while away cannot be
            // activated by waking the computer or switching back in.
            precondition(policy.observe(sharing: false, session: "away", available: true) == .stop)
            precondition(policy.observe(sharing: false, session: nil, available: true) == .idle)
            precondition(policy.observe(sharing: false, session: "away", available: true) == .stop)
            precondition(policy.observe(sharing: false, session: nil, available: true) == .idle)
            precondition(policy.observe(sharing: false, session: "fresh", available: true) == .show)
        }
        var overlapping = AssistPresence()
        overlapping.interrupt(.display)
        overlapping.interrupt(.console)
        overlapping.returned(.display)
        precondition(overlapping.observe(sharing: false, session: nil, available: true) == .idle)
        precondition(overlapping.needsIdle)
        precondition(overlapping.observe(sharing: false, session: "waiting", available: true) == .stop)
        overlapping.returned(.console)
        precondition(overlapping.observe(sharing: true, session: nil, available: true) == .stop)
        precondition(overlapping.observe(sharing: false, session: nil, available: true) == .idle)
        precondition(!overlapping.needsIdle)
        precondition(overlapping.observe(sharing: true, session: "blocked", available: false) == .stop)
        precondition(overlapping.observe(sharing: false, session: nil, available: true) == .idle)
        precondition(overlapping.observe(sharing: false, session: "blocked", available: true) == .stop)
        print("Passed synthetic screen interruption, overlap, stale request and fresh session checks.")
    }
}
