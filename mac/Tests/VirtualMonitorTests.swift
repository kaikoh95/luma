import AppKit

@main struct VirtualMonitorTests {
    @MainActor static func main() {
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
