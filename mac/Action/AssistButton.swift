import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CryptoKit

// The hub owns the short-lived, single-use review. A fresh helper must still
// find the same unique control. Coordinates are for the review overlay only.
enum AssistButton {
    static let changed = Failure("The window or button changed. Check the Mac and review again.")
    static let restricted = Failure("Use a regular app window without secure fields or dialogs.")
    static let unavailable = Failure("Couldn’t verify a visible, enabled button with that exact title.")
    static let complex = Failure("This window is too complex to check safely.")

    static func validLabel(_ label: String) -> Bool {
        (1...96).contains(label.utf16.count) &&
        label.utf8.elementsEqual(label.precomposedStringWithCanonicalMapping.utf8) &&
        label == label.trimmingCharacters(in: .whitespacesAndNewlines) &&
        label.unicodeScalars.allSatisfy {
            switch $0.properties.generalCategory {
            case .control, .format, .privateUse, .surrogate, .unassigned, .lineSeparator, .paragraphSeparator: return false
            default: return true
            }
        }
    }

    static func validSignature(_ value: String?) -> Bool {
        guard let value, value.utf8.count == 64 else { return false }
        return value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func checkAction(enabled: Bool?, actions: [String]?) throws {
        guard enabled == true, actions?.contains(kAXPressAction) == true else { throw unavailable }
    }

    static func permits(bundle: String, application: String, window: String, button: String) -> Bool {
        let id = bundle.lowercased()
        guard !id.isEmpty, validLabel(application), !id.hasPrefix("local.luma."),
              application.lowercased() != "luma", window.utf16.count <= 1024 else { return false }
        let blocked = ["loginwindow", "securityagent", "authorizationhost", "systempreferences",
                       "systemsettings", "coreservicesuiagent", "passwords", "keychainaccess",
                       "usernotificationcenter", "authenticationservices", "securityui", "tccdaemon"]
        if blocked.contains(where: id.contains) { return false }
        let sensitive = ["login", "log in", "sign in", "signin", "unlock", "password", "passcode",
                         "authenticate", "authentication", "permission", "authorize", "grant access",
                         "verification code", "touch id", "apple account", "apple id"]
        for value in [application, window, button] {
            let lower = value.lowercased()
            if sensitive.contains(where: lower.contains) { return false }
        }
        return !["allow", "always allow", "allow once", "allow access"].contains(button.lowercased())
    }

    struct Node<Element> {
        let role: String
        var subrole: String?
        var title: String?
        var focused = false
        var children: [Element] = []
    }

    // Finish the whole bounded walk even after a match. Missing nodes, a second
    // match, cycles and timeouts must never become a first-match fallback.
    static func find<Element>(_ label: String, in root: Element,
                              read: (Element, Int) throws -> Node<Element>) throws
        -> (element: Element, path: [Int], focus: [Int]) {
        var remaining = 384
        var match: (Element, [Int])?
        var focus: [Int]?
        func walk(_ element: Element, _ path: [Int]) throws {
            guard remaining > 0, path.count <= 18 else { throw complex }
            remaining -= 1
            let node = try read(element, remaining)
            guard node.children.count <= remaining else { throw complex }
            guard node.role != kAXSheetRole, node.role != "AXWebArea",
                  node.subrole != kAXSecureTextFieldSubrole, node.subrole != kAXDialogSubrole,
                  node.subrole != kAXSystemDialogSubrole else { throw restricted }
            if node.focused {
                guard focus == nil else { throw changed }
                focus = path
            }
            if node.role == kAXButtonRole, let title = node.title,
               title.compare(label, options: .caseInsensitive) == .orderedSame {
                guard match == nil else { throw Failure("More than one button has that title.") }
                match = (element, path)
            }
            for (index, child) in node.children.enumerated() { try walk(child, path + [index]) }
        }
        try walk(root, [])
        guard let match else { throw unavailable }
        guard let focus else { throw changed }
        return (match.0, match.1, focus)
    }

    struct Window {
        let id: CGWindowID
        let pid: pid_t
        let layer: Int
        let frame: CGRect
    }

    // Window server order is front to back. Do not guess which of two
    // same-sized, coincident windows belongs to the AX element.
    static func windowID(_ windows: [Window], pid: pid_t, frame: CGRect, button: CGRect) throws -> CGWindowID {
        let matches = windows.indices.filter {
            let item = windows[$0]
            return item.layer == 0 && item.pid == pid && item.frame.integral == frame.integral
        }
        guard matches.count == 1, let index = matches.first, windows[index].id != 0,
              !windows[..<index].contains(where: { $0.layer == 0 || $0.frame.intersects(button) }) else {
            throw Failure("Bring the window forward and uncover the entire button.")
        }
        return windows[index].id
    }

    struct Control: Encodable, Equatable {
        var path: [Int]
        var role, subrole, identifier: String
        var bounds: CGRect
    }

    struct Match: Encodable {
        var display: CGDirectDisplayID
        var screen: CGRect
        var pid: pid_t
        var launched: Double
        var bundle, application: String
        var windowID: CGWindowID
        var window: CGRect
        var windowTitle, title: String
        var button, focus: Control

        func reply(expected: String?, press: () throws -> Void) throws -> AssistCommand.Reply {
            guard button.role == kAXButtonRole, button.bounds.width >= 4, button.bounds.height >= 4,
                  screen.contains(button.bounds), window.contains(button.bounds),
                  screen.contains(CGPoint(x: window.midX, y: window.midY)),
                  screen.contains(CGPoint(x: focus.bounds.midX, y: focus.bounds.midY)) else { throw unavailable }
            guard permits(bundle: bundle, application: application, window: windowTitle, button: title) else { throw restricted }
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            let signature = SHA256.hash(data: try encoder.encode(self)).map { String(format: "%02x", $0) }.joined()
            if let expected {
                guard expected == signature else { throw changed }
                try press()
                return .init(ok: true)
            }
            return .init(ok: true, x: (button.bounds.midX - screen.minX) / screen.width,
                         y: (button.bounds.midY - screen.minY) / screen.height,
                         signature: signature, application: application)
        }
    }
}

extension AssistButton {
    @MainActor static func run(label: String, expected: String?, display: CGDirectDisplayID,
                               bounds: CGRect) throws -> AssistCommand.Reply {
        let deadline = ProcessInfo.processInfo.systemUptime + 1.8
        let system = AXUIElementCreateSystemWide()
        guard AXUIElementSetMessagingTimeout(system, 0.15) == .success,
              let app = NSWorkspace.shared.frontmostApplication, let bundle = app.bundleIdentifier,
              let name = app.localizedName?.precomposedStringWithCanonicalMapping, let launch = app.launchDate,
              app.activationPolicy == .regular, permits(bundle: bundle, application: name, window: "", button: label)
        else { throw restricted }
        let pid = app.processIdentifier
        let application = AXUIElementCreateApplication(pid)

        func withinBudget() throws {
            guard ProcessInfo.processInfo.systemUptime < deadline else { throw complex }
        }
        func attribute(_ node: AXUIElement, _ key: String) throws -> CFTypeRef? {
            try withinBudget()
            var value: CFTypeRef?
            switch AXUIElementCopyAttributeValue(node, key as CFString, &value) {
            case .success: return value
            case .attributeUnsupported, .noValue: return nil
            default: throw changed
            }
        }
        func element(_ node: AXUIElement, _ key: String) throws -> AXUIElement {
            guard let value = try attribute(node, key), CFGetTypeID(value) == AXUIElementGetTypeID() else { throw changed }
            return value as! AXUIElement
        }
        func frame(_ node: AXUIElement) throws -> CGRect {
            var point = CGPoint.zero, size = CGSize.zero
            guard let p = try attribute(node, kAXPositionAttribute), let s = try attribute(node, kAXSizeAttribute),
                  CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID(),
                  AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size),
                  point.x.isFinite, point.y.isFinite, size.width.isFinite, size.height.isFinite,
                  size.width > 0, size.height > 0 else { throw unavailable }
            return CGRect(origin: point, size: size)
        }
        func identity(_ node: AXUIElement, path: [Int]) throws -> Control {
            guard let role = try attribute(node, kAXRoleAttribute) as? String else { throw changed }
            let subrole = try attribute(node, kAXSubroleAttribute) as? String ?? ""
            let identifier = try attribute(node, kAXIdentifierAttribute) as? String ?? ""
            guard subrole != kAXSecureTextFieldSubrole, identifier.utf16.count <= 256 else { throw restricted }
            return try Control(path: path, role: role, subrole: subrole, identifier: identifier, bounds: frame(node))
        }
        let window = try element(application, kAXFocusedWindowAttribute)
        let focus = try element(system, kAXFocusedUIElementAttribute)
        let windowBounds = try frame(window)
        let windowTitle = try attribute(window, kAXTitleAttribute) as? String ?? ""
        func verifyFocus() throws {
            guard CGPreflightScreenCaptureAccess(), CGPreflightPostEventAccess(), AXIsProcessTrusted(),
                  CGMainDisplayID() == display, CGDisplayBounds(display) == bounds, CGDisplayIsActive(display) != 0,
                  let session = CGSessionCopyCurrentDictionary() as? [String: Any],
                  session[kCGSessionOnConsoleKey] as? Bool == true, session[kCGSessionLoginDoneKey] as? Bool == true,
                  !IsSecureEventInputEnabled(), app.isActive, !app.isHidden, !app.isTerminated,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  CFEqual(try element(system, kAXFocusedApplicationAttribute), application),
                  CFEqual(try element(application, kAXMainWindowAttribute), window),
                  CFEqual(try element(application, kAXFocusedWindowAttribute), window),
                  try attribute(window, kAXRoleAttribute) as? String == kAXWindowRole,
                  try attribute(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
                  try attribute(window, kAXMinimizedAttribute) as? Bool == false,
                  try attribute(window, kAXModalAttribute) as? Bool == false,
                  try frame(window) == windowBounds,
                  (try attribute(window, kAXTitleAttribute) as? String ?? "") == windowTitle,
                  CFEqual(try element(system, kAXFocusedUIElementAttribute), focus) else { throw changed }
        }
        func children(_ node: AXUIElement, remaining: Int) throws -> [AXUIElement] {
            var count = 0
            switch AXUIElementGetAttributeValueCount(node, kAXChildrenAttribute as CFString, &count) {
            case .attributeUnsupported, .noValue: return []
            case .success: break
            default: throw changed
            }
            guard count > 0 else { return [] }
            guard count <= remaining else { throw complex }
            var values: CFArray?
            guard AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, count, &values) == .success,
                  let nodes = values as? [AnyObject], nodes.count == count,
                  nodes.allSatisfy({ CFGetTypeID($0) == AXUIElementGetTypeID() }) else { throw changed }
            return nodes.map { $0 as! AXUIElement }
        }
        try verifyFocus()
        let result = try find(label, in: window) { node, remaining in
            var owner: pid_t = 0
            guard AXUIElementGetPid(node, &owner) == .success, owner == pid,
                  let role = try attribute(node, kAXRoleAttribute) as? String else { throw changed }
            // Never ask for AXValue or titles of text fields, even for matching.
            return try Node(role: role, subrole: attribute(node, kAXSubroleAttribute) as? String,
                            title: role == kAXButtonRole ? attribute(node, kAXTitleAttribute) as? String : nil,
                            focused: CFEqual(node, focus), children: children(node, remaining: remaining))
        }
        let button = result.element
        let mark = try identity(button, path: result.path)
        let focused = try identity(focus, path: result.focus)
        guard let title = try attribute(button, kAXTitleAttribute) as? String,
              title.compare(label, options: .caseInsensitive) == .orderedSame else { throw changed }
        func checkButton() throws {
            var names: CFArray?
            guard try attribute(button, kAXTitleAttribute) as? String == title,
                  CFEqual(try element(button, kAXWindowAttribute), window),
                  AXUIElementCopyActionNames(button, &names) == .success else { throw unavailable }
            try checkAction(enabled: attribute(button, kAXEnabledAttribute) as? Bool, actions: names as? [String])
        }
        try checkButton()
        let box = mark.bounds
        guard bounds.contains(box), windowBounds.contains(box) else { throw unavailable }
        // An element still present in AXChildren may be scrolled offscreen, hidden
        // under an overlay or clipped by its container. Require real hit tests.
        for (x, y) in [(0.5, 0.5), (0.15, 0.5), (0.85, 0.5), (0.5, 0.2), (0.5, 0.8)] {
            try withinBudget()
            var hit: AXUIElement?
            guard AXUIElementCopyElementAtPosition(system, Float(box.minX + x * box.width),
                                                  Float(box.minY + y * box.height), &hit) == .success,
                  var node = hit else { throw unavailable }
            for _ in 0..<4 {
                if CFEqual(node, button) { break }
                guard let role = try attribute(node, kAXRoleAttribute) as? String,
                      [kAXStaticTextRole, kAXImageRole, kAXGroupRole].contains(role) else { throw unavailable }
                node = try element(node, kAXParentAttribute)
            }
            guard CFEqual(node, button) else { throw unavailable }
        }
        let windowID = try windowID(visibleWindows(), pid: pid, frame: windowBounds, button: box)
        let match = Match(display: display, screen: bounds, pid: pid, launched: launch.timeIntervalSinceReferenceDate,
                          bundle: bundle, application: name, windowID: windowID, window: windowBounds,
                          windowTitle: windowTitle, title: title, button: mark, focus: focused)
        try verifyFocus()
        return try match.reply(expected: expected) {
            try checkButton()
            guard try identity(button, path: result.path) == mark, try identity(focus, path: result.focus) == focused,
                  try self.windowID(visibleWindows(), pid: pid, frame: windowBounds, button: box) == windowID else { throw changed }
            try verifyFocus()
            try withinBudget()
            guard !IsSecureEventInputEnabled(), AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else {
                throw Failure("Couldn’t confirm the press. Check the Mac before trying again.")
            }
        }
    }

    private static func visibleWindows() throws -> [Window] {
        guard let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]], entries.count <= 512 else { throw changed }
        return try entries.compactMap { item in
            guard let id = item[kCGWindowNumber as String] as? CGWindowID,
                  let pid = item[kCGWindowOwnerPID as String] as? pid_t,
                  let layer = item[kCGWindowLayer as String] as? Int,
                  let opacity = item[kCGWindowAlpha as String] as? CGFloat,
                  let dimensions = item[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: dimensions) else { throw changed }
            return opacity == 0 ? nil : Window(id: id, pid: pid, layer: layer, frame: frame)
        }
    }
}
