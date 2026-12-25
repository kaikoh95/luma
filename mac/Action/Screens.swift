// What of this Mac a viewer may look at: a whole display, or one window on it. Which of the two is named by the hub
// with every command; where it lies is read anew each time, so that a window that moves is followed.
import AppKit
import ApplicationServices
import ScreenCaptureKit

struct ScreenView: Decodable, Equatable {
    var display: UInt32?
    var window: UInt32?
}

struct WindowGone: Error {}

enum Screens {
    struct Place: Equatable {
        let display: CGDirectDisplayID
        /// The looked-at part, in the coordinates of all displays: what a point of the picture means.
        let area: CGRect
    }

    /// The display that shows most of a window, and the part of the window on it. Displays left of or above the main
    /// one have negative places.
    static func cut(_ window: CGRect, displays: [(id: CGDirectDisplayID, bounds: CGRect)]) -> Place? {
        let parts = displays.map { (id: $0.id, part: $0.bounds.intersection(window)) }
            .filter { !$0.part.isNull && $0.part.width >= 2 && $0.part.height >= 2 }
        guard let most = parts.max(by: { $0.part.width * $0.part.height < $1.part.width * $1.part.height })
        else { return nil }
        return Place(display: most.id, area: most.part)
    }

    /// The same part, counted from its own display's corner, as a capture wants it.
    static func source(_ area: CGRect, in display: CGRect) -> CGRect {
        area.offsetBy(dx: -display.minX, dy: -display.minY)
    }

    static var displays: [(id: CGDirectDisplayID, bounds: CGRect)] {
        var count: UInt32 = 0
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        guard CGGetActiveDisplayList(16, &ids, &count) == .success else { return [] }
        return ids.prefix(Int(count)).map { (id: $0, bounds: CGDisplayBounds($0)) }
    }

    private static func info(_ window: CGWindowID) -> (bounds: CGRect, pid: pid_t)? {
        let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], window) as? [[String: Any]]
        guard let row = list?.first, row[kCGWindowIsOnscreen as String] as? Bool == true,
              let rect = row[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: rect),
              let pid = row[kCGWindowOwnerPID as String] as? pid_t else { return nil }
        return (bounds, pid)
    }

    static func place(_ view: ScreenView) throws -> Place {
        if let window = view.window {
            guard let found = info(window), let place = cut(found.bounds, displays: displays) else { throw WindowGone() }
            return place
        }
        let id = view.display ?? CGMainDisplayID()
        guard view.display == nil || displays.contains(where: { $0.id == id }) else { throw WindowGone() }
        return Place(display: id, area: CGDisplayBounds(id))
    }

    /// Brings a chosen window to the front, so that what is pressed in its picture reaches it.
    static func front(_ window: CGWindowID) throws {
        guard let found = info(window) else { throw WindowGone() }
        NSRunningApplication(processIdentifier: found.pid)?.activate()
        let app = AXUIElementCreateApplication(found.pid)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success else { return }
        for element in value as? [AXUIElement] ?? [] {
            var position: CFTypeRef?, size: CFTypeRef?
            var at = CGPoint.zero, span = CGSize.zero
            AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &position)
            AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &size)
            guard let position, let size else { continue }
            AXValueGetValue(position as! AXValue, .cgPoint, &at)
            AXValueGetValue(size as! AXValue, .cgSize, &span)
            if CGRect(origin: at, size: span) == found.bounds {
                AXUIElementPerformAction(element, kAXRaiseAction as CFString)
                return
            }
        }
    }

    struct Display: Encodable {
        let display: UInt32
        let name, image: String
    }

    struct Window: Encodable {
        let window: UInt32
        let app, title: String
    }

    /// The displays with a small picture each, and the open windows by app and title.
    @MainActor static func list() async throws -> (displays: [Display], windows: [Window]) {
        let all = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        var shown: [Display] = []
        for (index, display) in all.displays.prefix(6).enumerated() {
            let configuration = SCStreamConfiguration()
            let factor = 240 / CGFloat(max(display.width, display.height, 1))
            configuration.width = max(2, Int(CGFloat(display.width) * factor))
            configuration.height = max(2, Int(CGFloat(display.height) * factor))
            let picture = try await SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration)
            let jpeg = NSBitmapImageRep(cgImage: picture)
                .representation(using: .jpeg, properties: [.compressionFactor: 0.6]) ?? Data()
            let screen = NSScreen.screens.first {
                ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
                    == display.displayID
            }
            shown.append(Display(display: display.displayID, name: screen?.localizedName ?? "Display \(index + 1)",
                                 image: "data:image/jpeg;base64," + jpeg.base64EncodedString()))
        }
        let windows = all.windows.filter {
            $0.windowLayer == 0 && $0.frame.width >= 160 && $0.frame.height >= 100 &&
                !($0.owningApplication?.applicationName ?? "").isEmpty
        }.prefix(40).map {
            Window(window: $0.windowID, app: String($0.owningApplication?.applicationName.prefix(60) ?? ""),
                   title: String(($0.title ?? "").prefix(120)))
        }
        return (shown, Array(windows))
    }
}
