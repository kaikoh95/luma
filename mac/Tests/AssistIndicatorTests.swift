import Foundation

// Test the revocation policy without a GUI, console queries, a running
// coordinator, real screen changes, or permission requests.
@main
enum AssistIndicatorTests {
    static func main() {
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
