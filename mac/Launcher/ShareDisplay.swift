import Carbon.HIToolbox
import CoreGraphics
import Foundation

/// Quartz reports the drawable desktop, not the physical monitor's power
/// switch. A monitor can be off while its display remains drawable. This
/// check is passive. Only the native host's opt-in standby path can ask
/// macOS to ready an already connected display.
enum ShareDisplay: Error {
    case ready, missing, asleep, inactive, locked, consoleUnavailable, capture

    static func classify(online:Bool, asleep:Bool, active:Bool, drawable:Bool) -> Self {
        guard online else { return .missing }
        guard !asleep else { return .asleep }
        return active && drawable ? .ready : .inactive
    }

    static func state(_ id:CGDirectDisplayID = CGMainDisplayID()) -> Self {
        guard id != kCGNullDirectDisplay, CGDisplayIsOnline(id) != 0 else { return .missing }
        return classify(online:true, asleep:CGDisplayIsAsleep(id) != 0,
                        active:CGDisplayIsActive(id) != 0, drawable:!CGDisplayBounds(id).isEmpty)
    }

    // Secure Input protects keyboard events. It is no state of the screen, so
    // the flag alone blocks nothing here. AssistButton refuses the one press.
    static func classifyConsole(locked: Bool, secureInput: Bool, current: Bool) -> Self? {
        if locked { return .locked }
        return current ? nil : .consoleUnavailable
    }

    private static var session: [String:Any] { CGSessionCopyCurrentDictionary() as? [String:Any] ?? [:] }
    static var screenLocked: Bool { session["CGSSessionScreenIsLocked"] as? Bool == true }
    // This user is at the console and has logged in.
    static var onConsole: Bool {
        let session = session
        return session[kCGSessionOnConsoleKey] as? Bool == true &&
            session[kCGSessionLoginDoneKey] as? Bool == true &&
            (session[kCGSessionUserIDKey] as? NSNumber)?.uint32Value == getuid()
    }

    static var consoleIssue: Self? {
        classifyConsole(locked:screenLocked, secureInput:IsSecureEventInputEnabled(), current:onConsole)
    }

    // A locked Mac with a dark display is locked: the browser can unlock it, and cannot wake a display.
    static func blocked(display: Self, console: Self?) -> Self? {
        if console == .locked { return .locked }
        return display == .ready ? console : display
    }

    static var currentConsole: Bool { consoleIssue == nil }

    static func verify(_ id:CGDirectDisplayID, bounds:CGRect) throws {
        let status = state(id), console = consoleIssue
        if let issue = blocked(display: status, console: console), issue == .locked || status != .ready { throw issue }
        guard id == CGMainDisplayID(), bounds == CGDisplayBounds(id) else { throw Self.inactive }
        if let console { throw console }
    }

    var reason: String? {
        switch self {
        case .ready: return nil
        case .missing, .inactive: return "display"
        case .asleep: return "asleep"
        case .locked: return "locked"
        case .consoleUnavailable: return "console"
        case .capture: return "capture"
        }
    }

    var message: String {
        switch self {
        case .ready: return "A monitor can be off if the desktop stays active. For display sleep, see Keep display ready for screen sharing in the Luma menu."
        case .missing: return "No main display is connected. Connect a display to share this Mac."
        case .inactive: return "The main display changed or is unavailable. Check Displays on the Mac and reconnect."
        case .asleep: return "The main display is asleep. Wake it locally, then connect again."
        case .locked: return "Unlock this Mac before reconnecting."
        case .consoleUnavailable: return "Return to the shared Mac login session before reconnecting."
        case .capture: return "Check Screen Recording access and the main display on the Mac before reconnecting."
        }
    }
}
