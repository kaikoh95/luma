#if LUMA_VIRTUAL_DISPLAY
import AppKit

/// One optional local display. Creating a display never grants screen access.
@MainActor final class VirtualMonitorMenu: NSObject {
    private let key = "prepareVirtualDisplayOnLaunch"
    private let automaticKey = "automaticallyPrepareHeadlessDisplay"
    private var handle: LumaVirtualMonitor?
    private var item: NSMenuItem?
    private var idle: (() async -> Bool)?
    private(set) var changing = false
    private var failed = false
    private var eligible = false
    var verifyAutomatic: (() async -> Bool)?
    var changed: (() -> Void)?
    var enabled: Bool { handle != nil }
    var available: Bool { enabled || LumaVirtualMonitor.available() }
    var automatic: Bool {
        available && !failed && Self.automatic(eligible: eligible,
            preference: UserDefaults.standard.object(forKey: automaticKey) as? Bool,
            startup: UserDefaults.standard.object(forKey: key) as? Bool)
    }

    static func automatic(eligible: Bool, preference: Bool?, startup: Bool?) -> Bool {
        // Earlier versions saved false when the owner declined startup.
        eligible && (preference ?? (startup != false))
    }

    static func noMonitor(success: Bool, count: UInt32, main: CGDirectDisplayID) -> Bool {
        success && count == 0 && main == kCGNullDirectDisplay
    }

    private static var noMonitor: Bool {
        var count: UInt32 = 0
        var display = CGDirectDisplayID()
        // A sleeping or secondary monitor still counts. Fail closed on an
        // uncertain display list and let macOS keep its existing arrangement.
        let success = CGGetOnlineDisplayList(1, &display, &count) == .success
        return noMonitor(success: success, count: count, main: CGMainDisplayID())
    }

    func updateEligibility(_ value: Bool) {
        eligible = value
        prepareIfNeeded()
    }

    // Only setup, permission checks and display changes call this. An
    // incoming request never initiates display creation.
    private func prepareIfNeeded() {
        guard !changing, !enabled, automatic, Self.noMonitor, let verifyAutomatic else { return }
        changing = true
        Task { @MainActor in
            defer { changing = false }
            guard await verifyAutomatic(), !enabled, automatic, Self.noMonitor else { return }
            start()
            update()
        }
    }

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
        NotificationCenter.default.addObserver(self,selector:#selector(displaysChanged),
            name:NSApplication.didChangeScreenParametersNotification,object:nil)
        // Preserve the owner's separate choice to always add a display,
        // even when other monitors are attached.
        if UserDefaults.standard.bool(forKey:key) && LumaVirtualMonitor.available() {
            start()
            if failed { UserDefaults.standard.set(false, forKey: key) }
        }
        update()
    }

    private func start() {
        guard handle == nil else { return }
        handle = LumaVirtualMonitor.open()
        failed = handle == nil
    }

    @objc private func displaysChanged() {
        update()
        prepareIfNeeded()
    }

    private func update() {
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
        changed?()
    }

    private func message(_ title:String, _ text:String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.runModal()
    }

    @objc func configure() {
        guard !changing, let idle else { return }
        changing = true
        Task { @MainActor in
            var tryAutomatic = false
            defer {
                changing = false
                update()
                if tryAutomatic { prepareIfNeeded() }
            }
            guard await idle() else {
                message("Set up the display locally", "Wait for Luma to connect. Finish sharing, app tasks and recording before changing displays.")
                return
            }
            guard LumaVirtualMonitor.available() || handle != nil else {
                message("Virtual display unavailable", "This version of macOS doesn’t support Luma’s experimental display. Connect a monitor to use screen sharing.")
                return
            }
            let adding = handle == nil
            let auto = automatic
            let alert = NSAlert()
            alert.messageText = adding ? "Add Luma Display to this Mac?" : "Remove Luma Display?"
            alert.informativeText = adding ?
                "Adds a 1280 × 800 monitor in your current desktop. Windows may move. Luma shares only the main display. Check Displays in System Settings before leaving this Mac. Keep it awake and unlocked to share. This experimental feature depends on macOS support." :
                "Windows may move. If this is the only display, screen sharing may become unavailable. Removing it also turns off startup and automatic setup."
            alert.addButton(withTitle:adding ? "Add display" : "Remove display")
            alert.addButton(withTitle:"Cancel")
            if adding {
                if eligible {
                    alert.informativeText += auto ?
                        "\n\nAutomatic setup is on. Luma can add a display when no monitor is connected and this Mac is idle and unlocked." :
                        "\n\nAutomatic setup is off. You can let Luma add a display only when no monitor is connected and this Mac is idle and unlocked."
                    alert.addButton(withTitle: auto ? "Turn Off Automatic Setup" : "Turn On Automatic Setup")
                }
                alert.showsSuppressionButton = true
                alert.suppressionButton?.title = "Add this display each time Luma opens"
                alert.suppressionButton?.state = .off
            }
            let response = alert.runModal()
            if response == .alertThirdButtonReturn, adding, eligible, await idle() {
                UserDefaults.standard.set(!auto, forKey: automaticKey)
                if !auto { failed = false; tryAutomatic = true }
                return
            }
            guard response == .alertFirstButtonReturn, await idle() else { return }
            if adding {
                start()
                guard handle != nil else {
                    message("macOS couldn’t add a display", "Check System Settings → Displays. The existing display and sharing permissions stay unchanged.")
                    return
                }
                UserDefaults.standard.set(alert.suppressionButton?.state == .on,forKey:key)
            } else {
                UserDefaults.standard.set(false, forKey: key)
                UserDefaults.standard.set(false, forKey: automaticKey)
                handle = nil
            }
        }
    }
}
#endif
