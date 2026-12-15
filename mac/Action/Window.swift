import AppKit
import ApplicationServices

extension Placement {
    // All frames passed to this method are in AX global points, y increasing downward.
    func bounds(on workArea: CGRect, current: CGRect) -> CGRect {
        switch self {
        case .maximize: return workArea
        case .left, .right:
            let half = floor(workArea.width / 2)
            return CGRect(x: self == .left ? workArea.minX : workArea.minX + half,
                          y: workArea.minY,
                          width: self == .left ? half : workArea.width - half,
                          height: workArea.height)
        case .center:
            let size = CGSize(width: min(current.width, workArea.width),
                              height: min(current.height, workArea.height))
            return CGRect(x: floor(workArea.midX - size.width / 2),
                          y: floor(workArea.midY - size.height / 2),
                          width: size.width, height: size.height)
        }
    }
}

@MainActor
enum WindowControl {
    private static func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var object: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &object) == .success
            else { return nil }
        return object
    }

    private static func readFrame(_ window: AXUIElement) throws -> CGRect {
        var position = CGPoint.zero
        var size = CGSize.zero
        guard let origin = attribute(window, kAXPositionAttribute),
              CFGetTypeID(origin) == AXValueGetTypeID(),
              AXValueGetValue(origin as! AXValue, .cgPoint, &position),
              let dimensions = attribute(window, kAXSizeAttribute),
              CFGetTypeID(dimensions) == AXValueGetTypeID(),
              AXValueGetValue(dimensions as! AXValue, .cgSize, &size) else {
            throw Failure("Couldn’t read this window’s size and location.")
        }
        return CGRect(origin: position, size: size)
    }

    private static func targetApp() throws -> NSRunningApplication {
        // A menu bar app becomes frontmost during review. Query just window ownership,
        // layer and dimensions to find the top visible regular app behind Luma.
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                  kCGNullWindowID) as? [[String: Any]] ?? []
        for row in windows {
            guard row[kCGWindowLayer as String] as? Int == 0,
                  let bounds = row[kCGWindowBounds as String] as? [String: Any],
                  (bounds["Width"] as? Double ?? 0) >= 100,
                  (bounds["Height"] as? Double ?? 0) >= 60,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t,
                  let application = NSRunningApplication(processIdentifier: pid),
                  application.activationPolicy == .regular,
                  application.bundleIdentifier != "local.luma.mac" else { continue }
            return application
        }
        throw Failure("Open a regular app window behind Luma and try again.")
    }

    static func move(_ placement: Placement) throws -> String {
        guard AXIsProcessTrusted() else {
            throw Failure("Enable Accessibility for Luma in System Settings → Privacy & Security. For a terminal launch, allow your terminal app. Then try again.")
        }
        let application = try targetApp()
        let name = application.localizedName ?? "the active app"
        let app = AXUIElementCreateApplication(application.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 1.5)
        guard let object = attribute(app, kAXFocusedWindowAttribute)
                ?? attribute(app, kAXMainWindowAttribute),
              CFGetTypeID(object) == AXUIElementGetTypeID() else {
            throw Failure("No focused window found in \(name).")
        }
        let window = object as! AXUIElement
        guard (attribute(window, "AXFullScreen") as? Bool) != true else {
            throw Failure("Leave full screen in \(name) first.")
        }
        let current = try readFrame(window)
        // Cocoa origins sit at bottom left. AX measures from the upper-left corner of
        // the primary display, including for displays placed above it or to its left.
        guard let primary = NSScreen.screens.first else { throw Failure("No display is available.") }
        let areas = NSScreen.screens.map { screen -> CGRect in
            let area = screen.visibleFrame
            return CGRect(x: area.minX, y: primary.frame.maxY - area.maxY,
                          width: area.width, height: area.height)
        }
        func overlap(_ area: CGRect) -> CGFloat {
            let clipped = area.intersection(current)
            return clipped.width * clipped.height
        }
        guard let area = areas.max(by: { overlap($0) < overlap($1) }) else {
            throw Failure("Couldn’t locate this window’s display.")
        }
        let destination = placement.bounds(on: area, current: current)
        var size = destination.size
        var position = destination.origin
        guard let sizeValue = AXValueCreate(.cgSize, &size),
              let positionValue = AXValueCreate(.cgPoint, &position) else {
            throw Failure("Couldn’t calculate the window position.")
        }
        if destination.size != current.size {
            guard AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, sizeValue) == .success
                else { throw Failure("\(name) does not allow resizing this window.") }
        }
        guard AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, positionValue) == .success
            else { throw Failure("\(name) does not allow moving this window.") }
        // Some apps clamp the size to the space remaining on the display before moving.
        if destination.size != current.size {
            AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, sizeValue)
        }
        let final = try readFrame(window)
        guard abs(final.minX - destination.minX) < 3, abs(final.minY - destination.minY) < 3,
              abs(final.width - destination.width) < 3, abs(final.height - destination.height) < 3 else {
            throw Failure("\(name) adjusted the requested size or position. Check the window.")
        }
        return "Adjusted the \(name) window."
    }
}
