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
    static let secureInput = Failure("Secure Input is on, so macOS did not take this button press. Press it again.")

    // Secure Input limits this one press and nothing else. Say so once and
    // never send the press again: the next one is a new request.
    static func press(secureInput held: Bool, perform: () -> Bool) throws {
        guard !held else { throw secureInput }
        guard perform() else { throw Failure("Couldn’t confirm the press. Check the Mac before trying again.") }
    }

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

    // Inspect exposes short control titles, so it is narrower than the
    // existing user-supplied exact button lookup.
    static func scopedApp(bundle: String, application: String, window: String) -> Bool {
        guard permits(bundle: bundle, application: application, window: window, button: "") else { return false }
        let blocked = ["luma", "safari", "chrome", "chromium", "browser", "firefox", "msedge", "microsoftedge",
                       "brave", "vivaldi", "opera", "webkit", "thebrowsercompany", "terminal", "iterm", "shell",
                       "warpterminal", "ghostty", "alacritty", "wezterm", "kitty", "xterm", "console", "scripteditor",
                       "automator", "shortcuts", "xcode", "vscode", "systemsettings", "systempreferences", "security",
                       "permissions", "keychain", "wallet", "password", "authenticator", "1password", "bitwarden",
                       "keepass", "controlcenter", "coreauth", "notificationcenter", "installer", "loginwindow"]
        let id = (bundle + " " + application).lowercased().filter { $0.isLetter || $0.isNumber }
        return !blocked.contains(where: id.contains) &&
            window.range(of: #"\b(?:terminal|shell|security|authentication|verification|password|credential|payment|billing|passkey|two.factor|log.in|sign.in|accessibility|screen recording)\b"#,
                         options: [.caseInsensitive, .regularExpression]) == nil
    }

    static func scopedLabel(_ label: String) -> Bool {
        guard validLabel(label),
              label.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\@:<>{}")) == nil,
              label.range(of: #"(?i)(?:\b(?:allow|authorize|grant|trust|admin|security|verify|verification|code|login|password|passcode|passkey|credentials?|token|keychain|payment|billing|secret|sign.in|log.in|terminal|shell|permission|sensitive|accessibility|install|sudo|run script|screen recording)\b|api[ _-]?key|(?:sk-|gh[pousr]_|xai-|github_pat_|AIza)[\w-]{6,}|\d{4}|[\w-]{32,})"#,
                          options: .regularExpression) == nil else { return false }
        return true
    }

    static func kind(role: String, subrole: String?, parent: String?) -> String? {
        switch role {
        case kAXRadioButtonRole: return parent == kAXTabGroupRole || subrole == "AXTabButton" ? "tab" : "radio"
        case kAXCheckBoxRole: return "checkbox"
        case kAXButtonRole: return subrole == "AXTabButton" ? "tab" : "button"
        case "AXTab": return "tab"
        default: return nil
        }
    }

    struct Item: Encodable {
        let label, role, signature: String
        let checked: Bool?
    }

    struct Scope: Encodable {
        let display: CGDirectDisplayID
        let pid: pid_t
        let launched: Double
        let bundle: String
        let window: CGWindowID
    }

    static func digest(_ value: some Encodable) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return SHA256.hash(data: try encoder.encode(value)).map { String(format: "%02x", $0) }.joined()
    }

    struct Node<Element> {
        let role: String
        var subrole: String?
        var title: String?
        var focused = false
        var children: [Element] = []
    }

    struct Hit<Element> {
        let element: Element
        let path: [Int]
        let title, role, kind: String
    }

    // Finish the whole bounded walk even after a match. Missing nodes, a second
    // match, cycles and timeouts must never become a first-match fallback.
    static func walkControls<Element>(in root: Element, read: (Element, Int) throws -> Node<Element>) throws
        -> (hits: [Hit<Element>], focus: [Int]) {
        var remaining = 384
        var hits: [Hit<Element>] = []
        var focus: [Int]?
        func walk(_ element: Element, _ path: [Int], _ parent: String?) throws {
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
            if let kind = kind(role: node.role, subrole: node.subrole, parent: parent), let title = node.title {
                hits.append(Hit(element: element, path: path, title: title, role: node.role, kind: kind))
            }
            for (index, child) in node.children.enumerated() { try walk(child, path + [index], node.role) }
        }
        try walk(root, [], nil)
        guard let focus else { throw changed }
        return (hits, focus)
    }

    static func unique<Element>(_ hits: [Hit<Element>], label: String?) throws -> [Hit<Element>] {
        if let label {
            let matches = hits.filter { $0.role == kAXButtonRole && $0.title.caseInsensitiveCompare(label) == .orderedSame }
            guard !matches.isEmpty else { throw unavailable }
            guard matches.count == 1 else { throw Failure("More than one button has that title.") }
            return matches
        }
        let counts = Dictionary(grouping: hits, by: { $0.title.folding(options: .caseInsensitive, locale: nil) })
        return hits.filter { scopedLabel($0.title) && counts[$0.title.folding(options: .caseInsensitive, locale: nil)]?.count == 1 }
    }

    static func find<Element>(_ label: String, in root: Element, read: (Element, Int) throws -> Node<Element>) throws
        -> (element: Element, path: [Int], focus: [Int]) {
        let scan = try walkControls(in: root, read: read)
        let hit = try unique(scan.hits, label: label)[0]
        return (hit.element, hit.path, scan.focus)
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
        var kind: String?
        var checked: Bool?

        func signature() throws -> String {
            guard button.bounds.width >= 4, button.bounds.height >= 4,
                  screen.contains(button.bounds), window.contains(button.bounds),
                  screen.contains(CGPoint(x: window.midX, y: window.midY)),
                  screen.contains(CGPoint(x: focus.bounds.midX, y: focus.bounds.midY)) else { throw unavailable }
            guard permits(bundle: bundle, application: application, window: windowTitle, button: title) else { throw restricted }
            if let kind {
                guard scopedLabel(title), scopedApp(bundle: bundle, application: application, window: windowTitle),
                      kind == "button" ? checked == nil : checked != nil else { throw restricted }
            } else if button.role != kAXButtonRole { throw unavailable }
            return try digest(self)
        }

        func reply(expected: String?, press: () throws -> Void) throws -> AssistCommand.Reply {
            let signature = try signature()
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
    @MainActor static func run(label: String?, expected: String?, scope: String? = nil, display: CGDirectDisplayID,
                               bounds: CGRect) throws -> AssistCommand.Reply {
        let deadline = ProcessInfo.processInfo.systemUptime + 1.8
        let system = AXUIElementCreateSystemWide()
        guard AXUIElementSetMessagingTimeout(system, 0.15) == .success,
              let app = NSWorkspace.shared.frontmostApplication, let bundle = app.bundleIdentifier,
              let name = app.localizedName?.precomposedStringWithCanonicalMapping, let launch = app.launchDate,
              app.activationPolicy == .regular, permits(bundle: bundle, application: name, window: "", button: label ?? "")
        else { throw restricted }
        if label == nil {
            guard scopedApp(bundle: bundle, application: name, window: ""), let location = app.bundleURL,
                  !NSWorkspace.shared.urlsForApplications(toOpen: URL(string: "https://example.org/")!).contains(where: {
                      $0.resolvingSymlinksInPath() == location.resolvingSymlinksInPath()
                  }) else { throw restricted }
        }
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
            try ShareDisplay.verify(display,bounds:bounds)
            guard CGPreflightScreenCaptureAccess(), CGPreflightPostEventAccess(), AXIsProcessTrusted(),
                  app.isActive, !app.isHidden, !app.isTerminated,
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
        if label == nil && !scopedApp(bundle: bundle, application: name, window: windowTitle) { throw restricted }
        let scan = try walkControls(in: window) { node, remaining in
            var owner: pid_t = 0
            guard AXUIElementGetPid(node, &owner) == .success, owner == pid,
                  let role = try attribute(node, kAXRoleAttribute) as? String else { throw changed }
            let named = label == nil ? kind(role: role, subrole: nil, parent: nil) != nil : role == kAXButtonRole
            return try Node(role: role, subrole: attribute(node, kAXSubroleAttribute) as? String,
                            title: named ? attribute(node, kAXTitleAttribute) as? String : nil,
                            focused: CFEqual(node, focus), children: children(node, remaining: remaining))
        }
        let hits = try unique(scan.hits, label: label)
        let focused = try identity(focus, path: scan.focus)
        let windows = try visibleWindows()
        let id = try windowID(windows, pid: pid, frame: windowBounds, button: .null)
        let current = try digest(Scope(display: display, pid: pid, launched: launch.timeIntervalSinceReferenceDate,
                                       bundle: bundle, window: id))
        guard scope == nil || scope == current else { throw changed }

        // Read only the binary state of an already verified checkbox, radio or
        // tab. There is no general-purpose value lookup or editable role here.
        func checked(_ hit: Hit<AXUIElement>) throws -> Bool? {
            if label != nil || hit.kind == "button" { return nil }
            guard [kAXCheckBoxRole, kAXRadioButtonRole, "AXTab", kAXButtonRole].contains(hit.role),
                  try attribute(hit.element, kAXRoleAttribute) as? String == hit.role else { throw changed }
            if hit.kind == "tab", let selected = try attribute(hit.element, kAXSelectedAttribute) as? Bool {
                return selected
            }
            guard [kAXCheckBoxRole, kAXRadioButtonRole].contains(hit.role),
                  let flag = try attribute(hit.element, kAXValueAttribute) as? NSNumber,
                  flag == 0 || flag == 1 else { throw unavailable }
            return flag.boolValue
        }

        func verify(_ hit: Hit<AXUIElement>, _ mark: Control, _ windows: [Window]) throws {
            let button = hit.element
            var names: CFArray?
            guard mark.role == hit.role, try attribute(button, kAXTitleAttribute) as? String == hit.title,
                  CFEqual(try element(button, kAXWindowAttribute), window),
                  AXUIElementCopyActionNames(button, &names) == .success else { throw unavailable }
            try checkAction(enabled: attribute(button, kAXEnabledAttribute) as? Bool, actions: names as? [String])
            let box = mark.bounds
            guard bounds.contains(box), windowBounds.contains(box), box.width >= 4, box.height >= 4,
                  (try? windowID(windows, pid: pid, frame: windowBounds, button: box)) == id else { throw unavailable }
            // AXChildren can include clipped or covered items. Require a hit
            // on this exact control or one of its non-interactive descendants.
            for (x, y) in [(0.5, 0.5), (0.15, 0.5), (0.85, 0.5), (0.5, 0.2), (0.5, 0.8)] {
                try withinBudget()
                var hitElement: AXUIElement?
                guard AXUIElementCopyElementAtPosition(system, Float(box.minX + x * box.width),
                                                      Float(box.minY + y * box.height), &hitElement) == .success,
                      var node = hitElement else { throw unavailable }
                for _ in 0..<4 {
                    if CFEqual(node, button) { break }
                    guard let role = try attribute(node, kAXRoleAttribute) as? String,
                          [kAXStaticTextRole, kAXImageRole, kAXGroupRole].contains(role) else { throw unavailable }
                    node = try element(node, kAXParentAttribute)
                }
                guard CFEqual(node, button) else { throw unavailable }
            }
        }
        var controls: [Item] = []
        for hit in hits {
            let mark: Control
            do {
                mark = try identity(hit.element, path: hit.path)
                try verify(hit, mark, windows)
            } catch let error as Failure where label == nil && error.detail == unavailable.detail { continue }
            let state: Bool?
            do { state = try checked(hit) }
            catch let error as Failure where label == nil && error.detail == unavailable.detail { continue }
            let match = Match(display: display, screen: bounds, pid: pid, launched: launch.timeIntervalSinceReferenceDate,
                              bundle: bundle, application: name, windowID: id, window: windowBounds,
                              windowTitle: windowTitle, title: hit.title, button: mark, focus: focused,
                              kind: label == nil ? hit.kind : nil, checked: state)
            if label == nil {
                guard permits(bundle: bundle, application: name, window: windowTitle, button: hit.title) else { continue }
                let signature = try match.signature()
                if expected != signature {
                    controls.append(Item(label: hit.title, role: hit.kind, signature: signature, checked: state))
                    if controls.count == 40 { break }
                    continue
                }
            }
            try verifyFocus()
            return try match.reply(expected: expected) {
                try verify(hit, mark, visibleWindows())
                guard try identity(hit.element, path: hit.path) == mark, try identity(focus, path: scan.focus) == focused,
                      try checked(hit) == state else { throw changed }
                try verifyFocus()
                try withinBudget()
                try press(secureInput: IsSecureEventInputEnabled()) {
                    AXUIElementPerformAction(hit.element, kAXPressAction as CFString) == .success
                }
            }
        }
        guard label == nil, expected == nil else { throw changed }
        try verifyFocus()
        return .init(ok: true, application: name, scope: current, controls: controls)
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
