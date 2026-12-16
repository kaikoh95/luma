import WebKit

/// Pin the existing window. Its saved frame, content limits and level
/// always belong to the regular dashboard, never to the floating layout.
@MainActor final class AgentWindow: NSObject, WKScriptMessageHandler {
    private struct Saved {
        let frame: NSRect
        let minimum: NSSize
        let level: NSWindow.Level
        let name: NSWindow.FrameAutosaveName
    }
    private static let world = WKContentWorld.world(name:"LumaAgentPin")
    private var original: Saved?
    // Only deliberate panel resizes survive Restore. Neither a smaller
    // display nor a temporary dashboard resize should change these values.
    private var panelWidth: CGFloat?
    private var panelHeight: CGFloat?
    private var resizeStart: NSSize?
    private weak var window: NSWindow?
    private weak var web: WKWebView?
    private var intent = 0
    var changed: ((Bool)->Void)?
    var pinned: Bool { original != nil }

    func install(in view: WKWebView, window: NSWindow) {
        self.window = window
        web = view
        let controller = view.configuration.userContentController
        controller.add(self, name:"lumaFloat")
        controller.addUserScript(WKUserScript(source:DashboardGesture.script(button:"data-luma-float"),
            injectionTime:.atDocumentStart, forMainFrameOnly:true, in:Self.world))
        for name in [NSWindow.willCloseNotification, NSWindow.willEnterFullScreenNotification] {
            NotificationCenter.default.addObserver(self, selector:#selector(reset(_:)), name:name, object:window)
        }
        for name in [NSWindow.willStartLiveResizeNotification, NSWindow.didEndLiveResizeNotification] {
            NotificationCenter.default.addObserver(self, selector:#selector(resize(_:)), name:name, object:window)
        }
    }
    @objc private func reset(_ notification:Notification) { restore() }

    @objc private func resize(_ notification: Notification) {
        guard pinned, let size = window?.frame.size else { return }
        if notification.name == NSWindow.willStartLiveResizeNotification {
            resizeStart = size
        } else if let start = resizeStart {
            resizeStart = nil
            if size.width != start.width { panelWidth = size.width }
            if size.height != start.height { panelHeight = size.height }
        }
    }

    private func update(_ error:String = "") {
        changed?(pinned)
        guard let web, DashboardNavigation.isDashboard(web.url), !LocalServer.linked(web.url) else { return }
        let detail: [String:Any] = ["pinned":pinned,"error":error]
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('lumaFloat',{detail}))",
            arguments:["detail":detail], in:nil, in:.page, completionHandler:nil)
    }
    func userContentController(_ controller:WKUserContentController, didReceive message:WKScriptMessage) {
        guard message.name == "lumaFloat", let web, web === message.webView,
              let action = message.body as? String, message.frameInfo.isMainFrame,
              let frame = message.frameInfo.request.url, DashboardNavigation.isDashboard(frame),
              DashboardNavigation.isDashboard(web.url), !LocalServer.linked(frame), !LocalServer.linked(web.url)
        else { return }
        if action == "restore" { restore(); return }
        guard action == "pin" else { return }
        intent += 1
        let serial = intent
        Task { @MainActor [weak self, weak web] in
            let gesture = try? await web?.callAsyncJavaScript("return globalThis.takeActivation?.() === true",
                arguments:[:], contentWorld:Self.world)
            guard let self, self.intent == serial else { return }
            guard gesture as? Bool == true, let web, let window = self.window,
                  window.isKeyWindow, NSApp.isActive, window.isVisible, window.attachedSheet == nil,
                  DashboardNavigation.isDashboard(web.url), !LocalServer.linked(web.url),
                  let visible = window.screen?.visibleFrame else {
                self.update("Select Pin in the active Luma window.")
                return
            }
            if !self.pin(in:visible) { self.update("Exit full screen or choose a larger display to pin Luma.") }
        }
    }
    @discardableResult func pin(in area:NSRect) -> Bool {
        guard let window, !pinned, !window.styleMask.contains(.fullScreen), window.attachedSheet == nil else { return false }
        let minimum = NSSize(width:390,height:540)
        let frameMinimum = window.frameRect(forContentRect:NSRect(origin:.zero,size:minimum)).size
        guard area.width >= frameMinimum.width, area.height >= frameMinimum.height else { return false }
        let width = min(area.width,max(frameMinimum.width,panelWidth ?? 424))
        let height = min(area.height,max(frameMinimum.height,panelHeight ?? window.frame.height))
        let rect = NSRect(x:max(area.minX,area.maxX-width-18),
                          y:max(area.minY,min(window.frame.maxY,area.maxY)-height),width:width,height:height)
        let name = window.frameAutosaveName
        let saved = Saved(frame:window.frame, minimum:window.contentMinSize, level:window.level, name:name)
        if !name.isEmpty {
            window.saveFrame(usingName:name)
            _ = window.setFrameAutosaveName("")
            guard window.frameAutosaveName.isEmpty else { return false }
        }
        original = saved
        window.contentMinSize = minimum
        window.setFrame(rect,display:true)
        window.level = .floating
        update()
        return true
    }

    func restore() {
        intent += 1
        guard let saved = original, let window else { return }
        original = nil
        resizeStart = nil
        window.level = saved.level
        window.contentMinSize = saved.minimum
        if !saved.name.isEmpty { _ = window.setFrameAutosaveName(saved.name) }
        let frame = Desktop.recoveryFrame(saved.frame,visible:NSScreen.screens.map(\.visibleFrame)) ?? saved.frame
        window.setFrame(frame,display:true)
        if !saved.name.isEmpty { window.saveFrame(usingName:saved.name) }
        update()
    }
}
