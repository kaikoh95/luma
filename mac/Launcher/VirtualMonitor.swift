#if LUMA_VIRTUAL_DISPLAY
import AppKit

/// One optional local display for a Mac that will be used without a monitor.
/// This menu has no HTTP, deep link or WebKit counterpart. Consent to create
/// a display grants no access and is independent of consent to share it.
@MainActor final class VirtualMonitorMenu: NSObject {
    private let key = "prepareVirtualDisplayOnLaunch"
    private var handle: LumaVirtualMonitor?
    private var item: NSMenuItem?
    private var idle: (() async -> Bool)?
    private var changing = false
    private var failed = false

    static func canChange(sharing:Bool, trusted:String?, request:String?, unlocked:Bool) -> Bool {
        unlocked && !sharing && trusted == nil && request == nil
    }

    static func status(online:Bool, main:Bool) -> String {
        if !online { return "Waiting for macOS to make the display available" }
        return main ? "Main display · 1280 × 800" : "Second display · Sharing still uses the main display"
    }

    func install(in menu:NSMenu, idle:@escaping () async -> Bool) {
        self.idle = idle
        let row = menu.addItem(withTitle:"Virtual display…",action:#selector(configure),keyEquivalent:"")
        item = row
        row.target = self
        NotificationCenter.default.addObserver(self,selector:#selector(update),
            name:NSApplication.didChangeScreenParametersNotification,object:nil)
        // Restore only on a subsequent local GUI launch after the owner
        // explicitly selected this option. Never react to an incoming request.
        if UserDefaults.standard.bool(forKey:key) && LumaVirtualMonitor.available() {
            start()
        }
        update()
    }

    private func start() {
        guard handle == nil else { return }
        handle = LumaVirtualMonitor.open()
        failed = handle == nil
        if failed { UserDefaults.standard.removeObject(forKey:key) }
    }

    @objc private func update() {
        guard let item else { return }
        item.state = handle == nil ? .off : .on
        let hint:String
        if let handle {
            hint = Self.status(online:CGDisplayIsOnline(handle.displayID) != 0,
                               main:CGMainDisplayID() == handle.displayID)
        } else if failed || !LumaVirtualMonitor.available() {
            hint = "Unavailable · Physical displays still work"
        } else {
            hint = "Use this Mac without a monitor · Experimental"
        }
        if #available(macOS 14.4, *) { item.subtitle = hint }
        item.toolTip = hint
    }

    private func message(_ title:String, _ text:String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.runModal()
    }

    @objc private func configure() {
        guard !changing, let idle else { return }
        changing = true
        Task { @MainActor in
            defer { changing = false; update() }
            guard await idle() else {
                message("Set up the display locally", "Wait for Luma to connect. Finish sharing, app tasks and recording before changing displays.")
                return
            }
            guard LumaVirtualMonitor.available() || handle != nil else {
                message("Virtual display unavailable", "This version of macOS doesn’t support Luma’s experimental display. Connect a monitor to use screen sharing.")
                return
            }
            let adding = handle == nil
            let alert = NSAlert()
            alert.messageText = adding ? "Add Luma Display to this Mac?" : "Remove Luma Display?"
            alert.informativeText = adding ?
                "Adds a 1280 × 800 monitor in your current desktop. Windows may move. Luma shares only the main display. Check Displays in System Settings before leaving this Mac. Keep it awake and unlocked to share. This experimental feature depends on macOS support." :
                "Windows may move. If this is the only display, screen sharing may become unavailable. Removing it also turns off startup for this display."
            alert.addButton(withTitle:adding ? "Add display" : "Remove display")
            alert.addButton(withTitle:"Cancel")
            if adding {
                alert.showsSuppressionButton = true
                alert.suppressionButton?.title = "Add this display each time Luma opens"
                alert.suppressionButton?.state = .off
            }
            guard alert.runModal() == .alertFirstButtonReturn, await idle() else { return }
            if adding {
                start()
                guard handle != nil else {
                    message("macOS couldn’t add a display", "Check System Settings → Displays. The existing display and sharing permissions stay unchanged.")
                    return
                }
                UserDefaults.standard.set(alert.suppressionButton?.state == .on,forKey:key)
            } else {
                UserDefaults.standard.removeObject(forKey:key)
                handle = nil
            }
        }
    }
}
#endif
