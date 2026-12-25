// Where a window lies, also on a display left of the main one. Made-up places; nothing of this Mac is read.
import CoreGraphics
import Foundation

@main struct ScreensTests {
    static func main() {
        let displays: [(id: CGDirectDisplayID, bounds: CGRect)] = [
            (1, CGRect(x: 0, y: 0, width: 1440, height: 900)),
            (2, CGRect(x: -1920, y: -100, width: 1920, height: 1080)),
        ]
        let left = Screens.cut(CGRect(x: -1000, y: 50, width: 800, height: 600), displays: displays)
        precondition(left == Screens.Place(display: 2, area: CGRect(x: -1000, y: 50, width: 800, height: 600)))
        precondition(Screens.source(left!.area, in: displays[1].bounds) == CGRect(x: 920, y: 150, width: 800, height: 600))
        // Most of it shows on the main display; the rest is cut away.
        let across = Screens.cut(CGRect(x: -100, y: 0, width: 600, height: 400), displays: displays)
        precondition(across == Screens.Place(display: 1, area: CGRect(x: 0, y: 0, width: 500, height: 400)))
        precondition(Screens.cut(CGRect(x: 5000, y: 0, width: 100, height: 100), displays: displays) == nil)
        // Keys for a looked-at window: it, or its sheet, has the focus, and it is the upper one in its place.
        let frame = CGRect(x: 0, y: 0, width: 800, height: 600), sheet = CGRect(x: 200, y: 40, width: 400, height: 200)
        let other = CGRect(x: 40, y: 40, width: 800, height: 600)
        func row(_ number: CGWindowID, _ bounds: CGRect) -> [String: Any] {
            [kCGWindowNumber as String: number, kCGWindowOwnerPID as String: pid_t(5),
             kCGWindowLayer as String: 0, kCGWindowBounds as String: bounds.dictionaryRepresentation]
        }
        let list = [row(7, frame), row(8, other), row(9, frame)]
        func takes(_ window: CGWindowID, _ focused: [CGRect], front: Bool = true) -> Bool {
            Screens.takesKeys(window, frontmost: front, focused: focused, windows: list)
        }
        precondition(takes(7, [frame]) && takes(7, [sheet, frame]))
        precondition(!takes(7, [other]) && !takes(7, [frame], front: false) && !takes(7, []))
        precondition(!takes(9, [frame]))
        // The pointer is left out only where the words say so, and the number reads the same for an older helper.
        precondition(ScreenView.named(["+0", "7"]) == ScreenView(window: 7, pointer: false))
        precondition(ScreenView.named(["3", "0"]) == ScreenView(display: 3) && UInt32("+3") == 3)
        print("ScreensTests passed")
    }
}
