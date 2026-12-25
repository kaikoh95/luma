import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ScreenCaptureKit

// The hub approves and expires sessions. Input is always one-shot. The separate
// frame pipe retains only a display filter, never frames or text.
enum AssistCommand {
    case frame
    case pointer(String, CGPoint, end: CGPoint?)
    case scroll(CGPoint?, Int32)
    case type(String)
    case key(String, [String])
    case button(label: String, signature: String?)
    case controls(scope: String?, signature: String?)
    case copied, paste(String), screens, front(UInt32)

    private struct Input: Decodable {
        let op: String
        let view: ScreenView?
        let x, y, endX, endY: Double?
        let dy: Int?
        let text, key: String?
        let mods: [String]?
        let label, signature, scope: String?
    }

    init(_ data: Data) throws {
        guard let raw = try? JSONDecoder().decode(Input.self, from: data) else {
            throw Failure("Expected a single screen assistance request.")
        }
        func point() throws -> CGPoint {
            guard let x = raw.x, let y = raw.y, (0...1).contains(x), (0...1).contains(y)
            else { throw Failure("Choose a position on the main display.") }
            return CGPoint(x: x, y: y)
        }
        switch raw.op {
        case "frame": self = .frame
        case "inspect", "activate":
            let activate = raw.op == "activate"
            let keys: Set<String> = activate ? ["op", "scope", "signature"] : ["op"]
            guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  Set(object.keys) == keys,
                  !activate || (AssistButton.validSignature(raw.scope) && AssistButton.validSignature(raw.signature))
            else { throw Failure("Inspect the current window and choose a listed control.") }
            self = .controls(scope: raw.scope, signature: raw.signature)
        case "locate", "pressLabel":
            let pressing = raw.op == "pressLabel"
            let keys: Set<String> = pressing ? ["op", "label", "signature"] : ["op", "label"]
            guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  Set(object.keys) == keys, let label = raw.label, AssistButton.validLabel(label),
                  !pressing || AssistButton.validSignature(raw.signature) else {
                throw Failure("Choose one exact button label and review the step again.")
            }
            self = .button(label: label, signature: raw.signature)
        case "click", "rightClick", "doubleClick", "secondClick", "middleClick", "move", "drag":
            var end: CGPoint?
            if raw.op == "drag" {
                guard let x = raw.endX, let y = raw.endY, (0...1).contains(x), (0...1).contains(y)
                else { throw Failure("Choose the end of the drag on the main display.") }
                end = CGPoint(x: x, y: y)
            }
            self = .pointer(raw.op, try point(), end: end)
        case "scroll":
            guard let dy = raw.dy, dy != 0, (-1200...1200).contains(dy) else {
                throw Failure("Scroll up to 1,200 pixels at a time.")
            }
            self = .scroll(raw.x == nil && raw.y == nil ? nil : try point(), Int32(dy))
        case "copied": self = .copied
        case "screens": self = .screens
        case "front":
            guard let window = raw.view?.window else { throw Failure("No window was named.") }
            self = .front(window)
        case "paste":
            guard let text = raw.text, (1...20_000).contains(text.utf16.count), !text.contains("\0")
            else { throw Failure("Nothing to paste.") }
            self = .paste(text)
        case "type":
            guard let text = raw.text, (1...500).contains(text.utf16.count),
                  !text.unicodeScalars.contains(where: {
                      $0.properties.generalCategory == .control || CharacterSet.newlines.contains($0)
                          || (0xF700...0xF8FF).contains($0.value)
                  }) else { throw Failure("Enter one line of up to 500 characters. Use the Return key separately.") }
            self = .type(text)
        case "key":
            let mods = raw.mods ?? []
            guard let name = raw.key, mods.allSatisfy({ Self.flags[$0] != nil }),
                  Self.named[name] != nil || (!mods.isEmpty && name.utf16.count == 1)
            else { throw Failure("Unsupported assistance key.") }
            self = .key(name, mods)
        default: throw Failure("Unsupported screen assistance request.")
        }
    }

    static let flags: [String: CGEventFlags] = ["cmd": .maskCommand, "ctrl": .maskControl,
                                                "alt": .maskAlternate, "shift": .maskShift]
    static let named = ["return": kVK_Return, "escape": kVK_Escape, "tab": kVK_Tab, "backspace": kVK_Delete,
                        "delete": kVK_ForwardDelete, "left": kVK_LeftArrow, "right": kVK_RightArrow,
                        "up": kVK_UpArrow, "down": kVK_DownArrow, " ": kVK_Space]

    /// The key that writes this character in the Mac's own layout, so that a shortcut is the one of that letter.
    @MainActor static func keyCode(_ name: String) -> CGKeyCode? {
        if let code = named[name] { return CGKeyCode(code) }
        guard let input = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
              let property = TISGetInputSourceProperty(input, kTISPropertyUnicodeKeyLayoutData) else { return nil }
        let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
        return data.withUnsafeBytes { raw -> CGKeyCode? in
            guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
            for code in 0..<UInt16(128) {
                var dead: UInt32 = 0
                var length = 0
                var written = [UniChar](repeating: 0, count: 4)
                let status = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()),
                                            OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, 4, &length, &written)
                if status == noErr, length == 1, String(utf16CodeUnits: written, count: 1) == name { return code }
            }
            return nil
        }
    }

    /// macOS takes no input of another program on its own password and Touch ID windows. Their owner's name is
    /// readable without a further permission.
    static func systemAsks() -> Bool {
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.contains { ["SecurityAgent", "coreautha"].contains($0[kCGWindowOwnerName as String] as? String) }
    }

    /// The processes that draw the Mac's own prompts (the list is from Pact, Apache-2.0).
    static let promptOwners: Set<String> = ["coreautha", "SecurityAgent", "AuthenticationServicesAgent",
                                            "UserNotificationCenter", "CoreServicesUIAgent"]

    /// What the viewer should know about the window under a press: one of the Mac's prompts, which may not react, or
    /// a window that forbids capture and so is not in the picture. The list is front to back.
    static func note(at location: CGPoint, in windows: [[String: Any]]) -> String? {
        for window in windows {
            guard (window[kCGWindowAlpha as String] as? Double ?? 1) > 0,
                  (window[kCGWindowLayer as String] as? Int ?? 0) < 1000,
                  let raw = window[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: raw), frame.contains(location) else { continue }
            if promptOwners.contains(window[kCGWindowOwnerName as String] as? String ?? "") { return "prompt" }
            return window[kCGWindowSharingState as String] as? Int == 0 ? "hidden" : nil
        }
        return nil
    }

    static func location(_ point: CGPoint, in bounds: CGRect) -> CGPoint {
        // The right and bottom edges belong to the adjacent display.
        CGPoint(x: bounds.minX + (point.x * (bounds.width - 1)).rounded(),
                y: bounds.minY + (point.y * (bounds.height - 1)).rounded())
    }

    static func frameSize(_ size: CGSize) -> CGSize {
        let factor = min(1, 1280 / max(size.width, size.height))
        return CGSize(width: max(1, (size.width * factor).rounded()),
                      height: max(1, (size.height * factor).rounded()))
    }

    struct Reply: Encodable {
        let ok: Bool
        var error: String?
        var screenReason: String?
        var image: String?
        var width, height: Int?
        var x, y: Double?
        var signature, application: String?
        var scope: String?
        var controls: [AssistButton.Item]?
        var frameSequence: Int?
        var note, code: String?
        var text: String? = nil
        var screens: [Screens.Display]? = nil
        var windows: [Screens.Window]? = nil
    }

    static func encodeFrame(_ image: CGImage) throws -> Reply {
        guard max(image.width, image.height) <= 1280 else { throw Failure("Unexpected display image size.") }
        let bitmap = NSBitmapImageRep(cgImage: image)
        for quality in [0.76, 0.56, 0.38, 0.2] {
            // Reserve room for the data URL, JSON and encrypted relay envelope.
            if let jpeg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: quality]),
               jpeg.count <= 396_000 {
                return Reply(ok: true, image: "data:image/jpeg;base64," + jpeg.base64EncodedString(),
                             width: image.width, height: image.height)
            }
        }
        throw Failure("This frame was too large. Try a simpler view on the Mac.")
    }

    @MainActor final class FrameSource {
        let id: CGDirectDisplayID
        let bounds: CGRect
        private var filter: SCContentFilter?

        /// The part of the display that is looked at, where it is one window of it.
        let area: CGRect
        /// Whether the Mac's pointer is in the pictures.
        let pointer: Bool

        init(id: CGDirectDisplayID = CGMainDisplayID(), area: CGRect? = nil, pointer: Bool = true) {
            self.id = id
            self.pointer = pointer
            bounds = CGDisplayBounds(id)
            self.area = area ?? bounds
        }

        private func verify() throws {
            try ShareDisplay.verify(id,bounds:bounds)
            guard CGPreflightScreenCaptureAccess(), AXIsProcessTrusted(),
                  CGPreflightPostEventAccess() else { throw ShareDisplay.capture }
        }

        func capture() async throws -> Reply {
            try verify()
            do {
                if filter == nil {
                    let options = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                    try verify()
                    guard let display = options.displays.first(where: { $0.displayID == id }) else { throw ShareDisplay.inactive }
                    filter = SCContentFilter(display: display, excludingWindows: [])
                }
                guard let filter else { throw ShareDisplay.inactive }
                let config = SCStreamConfiguration()
                let size = frameSize(area.size)
                if area != bounds { config.sourceRect = Screens.source(area, in: bounds) }
                config.width = Int(size.width)
                config.height = Int(size.height)
                config.showsCursor = pointer
                config.colorSpaceName = CGColorSpace.sRGB
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                try verify()
                let frame = try autoreleasepool { try encodeFrame(image) }
                try verify()
                return frame
            } catch let error as ShareDisplay {
                throw error
            } catch {
                try verify()
                throw ShareDisplay.capture
            }
        }
    }

    /// The text on the clipboard, unless a password app or another program marked it as private or passing.
    static func copiedText(_ board: NSPasteboard) -> String {
        let secret = ["transient", "concealed", "autogenerated", "agilebits", "1password", "onepassword", "bitwarden",
                      "lastpass", "dashlane", "com.apple.passwords", "keepass", "protonpass", "enpass",
                      "keychainaccess", "com.keepersecurity"]
        let types = (board.types ?? []).map { $0.rawValue.lowercased() }
        guard !types.contains(where: { type in secret.contains(where: type.contains) }) else { return "" }
        return String((board.string(forType: .string) ?? "").prefix(20_000))
    }

    static func copied() -> Reply {
        var reply = Reply(ok: true)
        reply.text = copiedText(.general)
        return reply
    }

    struct PasswordField: LocalizedError {
        var errorDescription: String? { "Luma does not type into password fields. Type it at the Mac." }
    }

    // Use geometry and role only. Never read a field's contents. A keyboard event
    // has no coordinates, so verify its focused destination before sending it.
    private static func keyboardTarget(in bounds: CGRect) throws {
        func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
            var result: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else { return nil }
            return result
        }
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.5)
        let unavailable = Failure("Focus a window on the Mac’s main display before typing.")
        let password = PasswordField()
        guard let focused = attribute(system, kAXFocusedUIElementAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else {
            // Some apps and web windows do not say what has the focus. The keys go there, unless the Mac guards them.
            if IsSecureEventInputEnabled() { throw password }
            return
        }
        let input = focused as! AXUIElement
        if attribute(input, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole {
            throw password
        }
        func visible(_ element: AXUIElement) -> Bool? {
            var point = CGPoint.zero
            var size = CGSize.zero
            guard let position = attribute(element, kAXPositionAttribute), let dimensions = attribute(element, kAXSizeAttribute),
                  CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(dimensions) == AXValueGetTypeID(),
                  AXValueGetValue(position as! AXValue, .cgPoint, &point),
                  AXValueGetValue(dimensions as! AXValue, .cgSize, &size), size.width > 0, size.height > 0 else { return nil }
            return bounds.contains(CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2))
        }
        if let onMain = visible(input) {
            if !onMain { throw unavailable }
        } else {
            guard let window = attribute(input, kAXWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID(),
                  visible(window as! AXUIElement) == true else { throw unavailable }
        }
    }

    static func chunks(_ text: String) -> [[UInt16]] {
        // A single Unicode keyboard event can carry at most 20 UTF-16 units.
        // Keep a surrogate pair together at the boundary.
        var result = [[UInt16]]()
        var part = [UInt16]()
        for scalar in text.unicodeScalars {
            if part.count + scalar.utf16.count > 20 {
                result.append(part)
                part.removeAll(keepingCapacity: true)
            }
            part.append(contentsOf: scalar.utf16)
        }
        if !part.isEmpty { result.append(part) }
        return result
    }

    /// `own` is the hub's word that the input is from the owner's own viewer.
    @MainActor func run(view: ScreenView = ScreenView(), own: Bool = false) async throws -> Reply {
        if case .screens = self {
            try ShareDisplay.verify(CGMainDisplayID(), bounds: CGDisplayBounds(CGMainDisplayID()))
            let found = try await Screens.list()
            var reply = Reply(ok: true)
            (reply.screens, reply.windows) = (found.displays, found.windows)
            return reply
        }
        let place = try Screens.place(view)
        let id = place.display
        let bounds = CGDisplayBounds(id)
        try ShareDisplay.verify(id,bounds:bounds)
        guard CGPreflightScreenCaptureAccess() else { throw ShareDisplay.capture }
        if case .frame = self { return try await FrameSource(id: id, area: place.area, pointer: view.pointer != false).capture() }
        if case .copied = self { return Self.copied() }

        guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
            throw Failure("On the Mac, allow Luma in System Settings → Privacy & Security → Accessibility, then reopen Luma.")
        }
        if case .button(let label, let signature) = self {
            return try AssistButton.run(label: label, expected: signature, display: id, bounds: bounds)
        }
        if case .controls(let scope, let signature) = self {
            return try AssistButton.run(label: nil, expected: signature, scope: scope, display: id, bounds: bounds)
        }
        let unavailable = Failure("Couldn’t send input. Check Accessibility access and the main display.")
        // No typing while the Mac asks for a password or a yes. The owner's own press is made, and may or may not be
        // taken. Nobody else's input reaches such a prompt.
        let keys: Bool
        switch self { case .type, .key, .paste: keys = true; default: keys = false }
        if keys || !own, Self.systemAsks() {
            return Reply(ok: false, error: "macOS accepts this only at the Mac.", screenReason: "secure-input")
        }
        guard let source = CGEventSource(stateID: .privateState) else { throw unavailable }
        func send(_ events: CGEvent?..., flags: CGEventFlags = []) throws {
            try ShareDisplay.verify(id,bounds:bounds)
            guard events.allSatisfy({ $0 != nil }) else { throw unavailable }
            for case let event? in events {
                event.flags = flags
                event.post(tap: .cghidEventTap)
            }
        }
        func key(_ code: CGKeyCode, _ text: [UInt16]? = nil, flags: CGEventFlags = []) throws {
            let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true)
            let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
            if let text {
                down?.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text)
                up?.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text)
            }
            try send(down, up, flags: flags)
        }
        // A window is looked at: keys that would land in another one are not sent.
        if keys, let window = view.window, !Screens.takesKeys(window) { throw Failure("Click the window first.") }
        switch self {
        case .frame, .button, .controls, .copied, .screens: throw unavailable
        case .front(let window): try Screens.front(window)
        case .paste(let text):
            try Self.keyboardTarget(in: bounds)
            // Marked as passing and private, so that no clipboard history keeps it, Luma's own included.
            let board = NSPasteboard.general
            board.clearContents()
            board.declareTypes([.string, .init("org.nspasteboard.TransientType"),
                                .init("org.nspasteboard.ConcealedType")], owner: nil)
            guard board.setString(text, forType: .string), let code = Self.keyCode("v") else { throw unavailable }
            try key(code, flags: .maskCommand)
        case .pointer(let action, let point, let end):
            let location = Self.location(point, in: place.area)
            let button: CGMouseButton = action == "rightClick" ? .right : action == "middleClick" ? .center : .left
            let kinds: (down: CGEventType, up: CGEventType, drag: CGEventType) = button == .right
                ? (.rightMouseDown, .rightMouseUp, .rightMouseDragged) : button == .center
                ? (.otherMouseDown, .otherMouseUp, .otherMouseDragged) : (.leftMouseDown, .leftMouseUp, .leftMouseDragged)
            func mouse(_ type: CGEventType, at position: CGPoint, count: Int64 = 1) -> CGEvent? {
                let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: position,
                                    mouseButton: button)
                event?.setIntegerValueField(.mouseEventClickState, value: count)
                return event
            }
            func pause(_ milliseconds: UInt64) async { try? await Task.sleep(nanoseconds: milliseconds * 1_000_000) }
            let note = action == "move" ? nil : Self.note(at: location, in: CGWindowListCopyWindowInfo(
                [.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [])
            try send(mouse(.mouseMoved, at: location, count: 0))
            if action == "move" { return Reply(ok: true) }
            // The Mac takes a press as a hand makes it: move, a moment, down, a moment, up.
            var held = location
            func press(_ count: Int64) async throws {
                await pause(16)
                let up = mouse(kinds.up, at: location, count: count)
                try send(mouse(kinds.down, at: location, count: count))
                // Whatever happens next, the button does not stay down.
                var released = false
                defer { if !released { up?.post(tap: .cghidEventTap) } }
                await pause(30)
                if let end {
                    let destination = Self.location(end, in: place.area)
                    for step in 1...12 {
                        let part = CGFloat(step) / 12
                        held = CGPoint(x: location.x + (destination.x - location.x) * part,
                                       y: location.y + (destination.y - location.y) * part)
                        try send(mouse(kinds.drag, at: held))
                        await pause(8)
                    }
                    await pause(30)
                }
                up?.location = held
                try send(up)
                released = true
            }
            if action == "doubleClick" {
                try await press(1)
                try await press(2)
            } else {
                try await press(action == "secondClick" ? 2 : 1)
            }
            return Reply(ok: true, note: note)
        case .scroll(let point, let dy):
            guard let location = point.map({ Self.location($0, in: place.area) }) ?? CGEvent(source: nil)?.location,
                  place.area.contains(location) else { throw Failure("Move the pointer to the main display first.") }
            let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: -dy, wheel2: 0, wheel3: 0)
            event?.location = location
            try send(event)
        case .type(let text):
            try Self.keyboardTarget(in: bounds)
            for chunk in Self.chunks(text) { try key(0, chunk) }
        case .key(let name, let mods):
            // A shortcut goes to the app in front, with or without a focused field.
            if mods.isEmpty { try Self.keyboardTarget(in: bounds) }
            guard let code = Self.keyCode(name) else { throw unavailable }
            try key(code, flags: mods.reduce(into: CGEventFlags()) { $0.formUnion(Self.flags[$1] ?? []) })
        }
        return Reply(ok: true)
    }
}
