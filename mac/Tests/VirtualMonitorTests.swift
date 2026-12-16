import AppKit

@main struct VirtualMonitorTests {
    @MainActor static func main() {
        for eligible in [false, true] {
            for preference: Bool? in [nil, false, true] {
                for startup: Bool? in [nil, false, true] {
                    let enabled = VirtualMonitorMenu.automatic(eligible: eligible, preference: preference, startup: startup)
                    if !eligible || preference == false { precondition(!enabled) }
                    else if preference == true { precondition(enabled) }
                    else { precondition(enabled == (startup != false)) }
                }
            }
        }
        precondition(VirtualMonitorMenu.noMonitor(success: true, count: 0, main: kCGNullDirectDisplay))
        precondition(!VirtualMonitorMenu.noMonitor(success: false, count: 0, main: kCGNullDirectDisplay))
        precondition(!VirtualMonitorMenu.noMonitor(success: true, count: 0, main: 1))
        precondition(!VirtualMonitorMenu.noMonitor(success: true, count: 1, main: kCGNullDirectDisplay))
        precondition(!VirtualMonitorMenu.noMonitor(success: true, count: 2, main: 1))
        for sharing in [false,true] {
            for trusted: String? in [nil,"user"] {
                for request: String? in [nil,"pending"] {
                    for unlocked in [false,true] {
                        let ready = VirtualMonitorMenu.canChange(sharing:sharing,trusted:trusted,request:request,unlocked:unlocked)
                        precondition(ready == (!sharing && trusted == nil && request == nil && unlocked))
                    }
                }
            }
        }
        precondition(VirtualMonitorMenu.status(online:false,main:true).contains("Waiting"))
        precondition(VirtualMonitorMenu.status(online:true,main:false).contains("Second"))
        precondition(VirtualMonitorMenu.status(online:true,main:true).contains("Main"))
        let supported = LumaVirtualMonitor.available()
        print("PASS Virtual display · local setup checks and display identity · runtime support \(supported) · no display created")
    }
}
