import Foundation

// No ProcessInfo activity, preferences, hub connection or GUI in these tests.
@main
@MainActor
struct AgentActivityTests {
    static func main() async throws {
        func status(_ value: String) throws -> Hub.Status { try Hub.decodeStatus(Data(value.utf8)) }
        let working = try status("""
            {"pending":4,"sharing":true,"screenAccounts":2,"agent":"external","linked":true,"working":2,"waiting":1}
            """)
        precondition(working.pending == 4 && working.sharing)
        precondition(working.setup == .init(screenAccounts: 2, agent: .external, linked: true))
        let waiting = try status(#"{"pending":1,"sharing":false,"linked":false,"working":0,"waiting":1}"#)
        precondition(waiting.setup == .init(screenAccounts: nil, agent: nil, linked: false))
        let idle = try status(#"{"pending":0,"sharing":false,"agent":"off","linked":false,"working":0,"waiting":0}"#)
        precondition(idle.setup.agent == .off)
        for bad in ["-1", "false", "1.5", "null", #""1""#] {
            let json = #"{"pending":0,"sharing":false,"linked":false,"working":\#(bad),"waiting":0}"#
            precondition((try? status(json)) == nil)
        }

        var starts = 0, finishes = 0
        let begin: AgentActivity.Begin = { options, reason in
            precondition(options == [.idleSystemSleepDisabled] && !reason.isEmpty)
            precondition(starts == finishes, "Never acquire twice")
            starts += 1
            return {
                precondition(starts == finishes+1, "Never end twice")
                finishes += 1
            }
        }
        let activity = AgentActivity(begin: begin)
        precondition(!activity.hasWork)
        activity.observe(working)
        precondition(activity.hasWork)
        precondition(!activity.enabled && !activity.keepingAwake && starts == 0)
        precondition(activity.summary == "Agent · 2 active · 1 waiting")
        activity.setEnabled(true)
        activity.observe(working)
        activity.observe(working)
        precondition(activity.keepingAwake && starts == 1)
        activity.observe(waiting)
        precondition(activity.hasWork)
        precondition(!activity.keepingAwake && finishes == 1 && activity.enabled)
        activity.observe(working)
        activity.observe(idle)
        precondition(!activity.hasWork)
        precondition(finishes == 2)
        activity.observe(working)
        activity.setEnabled(false)
        activity.observe(working)
        precondition(starts == 3 && finishes == 3)
        activity.setEnabled(true)
        activity.observe(nil)
        precondition(!activity.hasWork)
        precondition(finishes == 4 && activity.summary == "Agent status unavailable")
        activity.observe(working, requestedAt: .now - .seconds(15))
        precondition(!activity.keepingAwake && starts == 4)
        activity.observe(working)
        activity.clear()
        activity.clear()
        precondition(finishes == 5 && activity.enabled)
        let legacy = try status(#"{"jobs":[{"target":"mac","status":"pending"}]}"#)
        activity.observe(legacy)
        precondition(legacy.pending == 1 && !activity.keepingAwake)

        // A persisted opt-in must wait for a new poll. Even if that poll
        // never returns again, the activity expires independently.
        var restarted: AgentActivity? = AgentActivity(enabled: true, lifetime: .milliseconds(60), begin: begin)
        precondition(!restarted!.keepingAwake)
        restarted!.observe(working)
        precondition(starts == 6)
        let deadline = ContinuousClock.now + .seconds(2)
        while finishes < 6 && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        precondition(finishes == 6 && !restarted!.keepingAwake && !restarted!.hasWork)
        restarted!.observe(working)
        restarted = nil
        precondition(starts == 7 && finishes == 7)
        print("Passed compact host status, opt-in, work and approval transitions, stale samples, expiry and shutdown.")
    }
}
