import AppKit
import IOKit.pwr_mgt

/// Standby is available only for an already authorized full-control pairing.
/// An IOKit assertion is local to this process. It cannot unlock the Mac,
/// approve a pairing, change a power setting or send input.
@MainActor final class SharingDisplayPower {
    typealias Release = () -> Void
    typealias Acquire = () -> Release?
    private let wake: Acquire
    private let hold: Acquire
    private let lifetime: Duration
    private var wakeRelease: Release?
    private var holdRelease: Release?
    private var expiry: Task<Void,Never>?
    private var lastWake: String?
    private(set) var enabled = false
    var holding: Bool { holdRelease != nil }
    var changed: (() -> Void)?

    init(lifetime:Duration = .seconds(7),wake:@escaping Acquire = {
        var id: IOPMAssertionID = 0
        let reason = "Luma authorized remote display" as CFString
        guard IOPMAssertionDeclareUserActivity(reason,kIOPMUserActiveRemote,&id) == kIOReturnSuccess else { return nil }
        return { IOPMAssertionRelease(id) }
    },hold:@escaping Acquire = {
        var id: IOPMAssertionID = 0
        let reason = "Luma is sharing this display with an approved viewer" as CFString
        // An independent OS deadline also applies if the app stops polling.
        guard IOPMAssertionCreateWithDescription(kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
            reason,nil,nil,nil,7,kIOPMAssertionTimeoutActionRelease as CFString,&id) == kIOReturnSuccess else { return nil }
        return { IOPMAssertionRelease(id) }
    }) {
        self.lifetime = lifetime
        self.wake = wake
        self.hold = hold
    }

    // A console dictionary alone cannot establish that a session is unlocked.
    // Require an ordinary foreground app with matching accessibility focus.
    // Read only the process identity, never a window title, field or its value.
    static func unlocked() -> Bool {
        guard NSApp.isProtectedDataAvailable, ShareDisplay.currentConsole, AXIsProcessTrusted(),
              CGPreflightPostEventAccess(), CGPreflightScreenCaptureAccess(),
              let application = NSWorkspace.shared.frontmostApplication, application.activationPolicy == .regular,
              application.isActive, !application.isHidden, !application.isTerminated,
              let bundle = application.bundleIdentifier?.lowercased(),
              !["loginwindow","securityagent","screensaver","authorizationhost","lockscreen"].contains(where:bundle.contains)
        else { return false }
        let system = AXUIElementCreateSystemWide()
        var value: CFTypeRef?
        var pid: pid_t = 0
        guard AXUIElementSetMessagingTimeout(system,0.15) == .success,
              AXUIElementCopyAttributeValue(system,kAXFocusedApplicationAttribute as CFString,&value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID(),
              AXUIElementGetPid(value as! AXUIElement,&pid) == .success,
              pid == application.processIdentifier && pid > 0 else { return false }
        return true
    }

    func setEnabled(_ value:Bool) {
        enabled = value
        if !value { clear() }
        changed?()
    }
    func prepare(session:String, approvedID:String?, unlocked:Bool, display:ShareDisplay) -> Bool {
        guard enabled, !session.isEmpty, approvedID == session, unlocked, display == .asleep,
              lastWake != session, wakeRelease == nil, !holding else { return false }
        lastWake = session // One power request, including if the OS declines it.
        wakeRelease = wake()
        return wakeRelease != nil
    }
    func finishWake() {
        wakeRelease?()
        wakeRelease = nil
    }
    func confirm(session:String, active:Bool, visible:Bool, grants:Hub.ScreenPermissions?,
                 requestedAt:ContinuousClock.Instant = .now) {
        let until = requestedAt.advanced(by:lifetime)
        guard enabled, !session.isEmpty, active, visible, until > .now,
              let grants, grants.screenRecording, grants.accessibility, grants.postEvent,
              let next = hold() else { clear(); return }
        let previous = holdRelease
        holdRelease = next
        previous?()
        finishWake()
        if previous == nil { changed?() }
        expiry?.cancel()
        expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(until:until,clock:.continuous) } catch { return }
            if !Task.isCancelled { self?.clear() }
        }
    }
    func clear() {
        expiry?.cancel()
        expiry = nil
        finishWake()
        if let end = holdRelease { holdRelease = nil; end(); changed?() }
    }
    deinit {
        expiry?.cancel()
        wakeRelease?()
        holdRelease?()
    }
}
