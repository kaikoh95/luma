import AppKit

enum Desktop {
    // Launch Services normally sends a reopen event. Direct launches of a
    // second build should also return to the first copy before starting a hub.
    struct ProcessOrder: Comparable {
        let date: Date?
        let pid: pid_t

        static func < (lhs: Self, rhs: Self) -> Bool {
            if let l = lhs.date, let r = rhs.date, l != r { return l < r }
            return lhs.pid < rhs.pid
        }
    }

    @MainActor static func activateExisting() -> Bool {
        guard let id = Bundle.main.bundleIdentifier else { return false }
        let app = NSRunningApplication.current
        func order(_ item: NSRunningApplication) -> ProcessOrder {
            ProcessOrder(date: item.launchDate, pid: item.processIdentifier)
        }
        let copies = NSRunningApplication.runningApplications(withBundleIdentifier: id)
        guard let first = copies.filter({ !$0.isTerminated && $0.processIdentifier != app.processIdentifier })
                .min(by: { order($0) < order($1) }), order(first) < order(app) else { return false }
        NSApp.yieldActivation(to: first)
        first.unhide()
        first.activate(options: .activateAllWindows)
        return true
    }

    // Keep a saved position when its title bar is reachable. Recover an
    // off-screen window after unplugging a monitor or changing resolutions.
    static func recoveryFrame(_ frame: NSRect, visible: [NSRect]) -> NSRect? {
        guard let area = visible.first else { return nil }
        let title = NSRect(x: frame.minX, y: frame.maxY - 28, width: frame.width, height: 28)
        guard !visible.contains(where: {
            let overlap = title.intersection($0)
            return overlap.width >= 140 && overlap.height >= 16
        }) else { return nil }
        let width = min(area.width, frame.width)
        let height = min(area.height, frame.height)
        return NSRect(x: floor(area.midX - width/2), y: floor(area.midY - height/2), width: width, height: height)
    }
}
