import WebKit

/// Local-only app tasks use the host's authenticated foreground-window
/// adapter. A page can propose a goal, never start a viewer or send input.
@MainActor final class LocalAppTask: NSObject, WKScriptMessageHandler {
    private static let world = WKContentWorld.world(name:"LumaLocalTask")
    weak var hub: Hub?
    private weak var web: WKWebView?
    var available: ()->Bool = { false }
    private var stopping = false
    var active: Bool { run != nil || stopping }
    private var run: Run?
    private var panel: NSPanel?
    private var sheet: NSWindow?
    private let title = NSTextField(labelWithString:"")
    private let subtitle = NSTextField(labelWithString:"")
    private let handoff = NSButton()
    private let cancel = NSButton()

    struct Goal {
        let chatId,text,revision: String
        let handoffId: String?
        init?(_ body: [String:String]) {
            let handoff = body["handoffId"]
            guard body.count == (handoff == nil ? 4 : 5), body["op"] == "goal", let chat = body["chatId"],
                  handoff == nil || handoff == chat,
                  let revision = body["providerRevision"],
                  [chat,revision].allSatisfy({UUID(uuidString:$0)?.uuidString.lowercased() == $0}),
                  let value = body["text"]?.trimmingCharacters(in:.whitespacesAndNewlines),
                  !value.isEmpty, value.utf16.count <= 1000,
                  value.range(of:#"[\p{C}\p{Zl}\p{Zp}]"#, options:.regularExpression) == nil else { return nil }
            chatId = chat
            handoffId = handoff
            self.revision = revision
            text = value
        }
    }
    private struct Result: Decodable {
        struct Work: Decodable { let chatId,stage,detail:String }
        let ok: Bool
        let id: String
        let application,scope: String?
        let work: Work?
    }
    private final class Run {
        let id = UUID().uuidString.lowercased()
        let goal: Goal
        let hub: Hub
        var stage = "", detail = "", application = ""
        var target: NSRunningApplication?
        var monitor, heartbeat, timeout: Task<Void,Never>?
        var reserving = false
        var revision = 0
        var changing = false
        init(_ goal: Goal, hub: Hub) { self.goal = goal; self.hub = hub }
    }

    func install(in view: WKWebView, window: NSWindow) {
        web = view
        let controller = view.configuration.userContentController
        controller.add(self,name:"lumaAppTask")
        controller.addUserScript(WKUserScript(source: DashboardGesture.script(button:"data-luma-app-task"),
            injectionTime:.atDocumentStart, forMainFrameOnly:true, in:Self.world))
        let workspace = NSWorkspace.shared.notificationCenter
        for event in [NSWorkspace.willSleepNotification,NSWorkspace.screensDidSleepNotification,
                      NSWorkspace.sessionDidResignActiveNotification] {
            workspace.addObserver(self,selector:#selector(interrupt(_:)),name:event,object:nil)
        }
        let center = NotificationCenter.default
        center.addObserver(self,selector:#selector(interrupt(_:)),name:.NSApplicationProtectedDataWillBecomeUnavailable,object:nil)
        center.addObserver(self,selector:#selector(interrupt(_:)),name:NSWindow.willCloseNotification,object:window)
    }
    @objc private func interrupt(_ note:Notification) { stop() }
    private var local: Bool {
        guard let web else { return false }
        return DashboardNavigation.isDashboard(web.url) && !LocalServer.linked(web.url)
    }
    private var ready: Bool {
        local && available() && AssistIndicator.consoleAvailable && hub?.ready == true
    }
    private func visible(_ item: Run) -> Bool {
        guard run === item, ready, let panel, panel.isVisible, panel.occlusionState.contains(.visible),
              let main = NSScreen.screens.first else { return false }
        return main.frame.contains(panel.frame)
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaAppTask", local, let web, message.webView === web,
              message.frameInfo.isMainFrame, let frame = message.frameInfo.request.url,
              DashboardNavigation.isDashboard(frame), !LocalServer.linked(frame),
              let data = message.body as? [String:Any], let chat = data["chatId"] as? String,
              UUID(uuidString:chat) != nil else { return }
        if data["op"] as? String == "stopGoal" {
            if run?.goal.chatId == chat { stop() }
            return
        }
        guard let body = data as? [String:String], let goal = Goal(body) else {
            emit(chat,"failed","Use one line of up to 1,000 characters. Refresh if Luma intelligence settings changed.")
            return
        }
        guard !active, ready, let hub, web.window?.isKeyWindow == true, NSApp.isActive else {
            emit(chat,"failed","Open Luma on this Mac. End any screen session or recording first.")
            return
        }
        let item = Run(goal,hub:hub)
        run = item
        Task { @MainActor [weak self, weak web] in
            let approved = try? await web?.callAsyncJavaScript("return globalThis.takeActivation?.() === true",
                arguments:[:],contentWorld:Self.world)
            guard let self, self.run === item else { return }
            guard approved as? Bool == true else { return self.finish(item,"failed","Choose the app task button on this Mac.") }
            await self.begin(item)
        }
    }

    private func send(_ item:Run, _ op:String, _ fields:[String:String] = [:]) async throws -> Result {
        guard run === item, item.hub === hub, ready else { throw CancellationError() }
        var request = fields
        request["id"] = item.id
        request["op"] = op
        let result = try JSONDecoder().decode(Result.self,from:await item.hub.appTask(request))
        guard run === item, item.hub === hub, result.ok, result.id == item.id else {
            if op == "reserve" { release(item) }
            throw CancellationError()
        }
        return result
    }
    private func begin(_ item: Run) async {
        show(item,"confirming","Checking access on this Mac…")
        do {
            let status = try await item.hub.status()
            guard !status.sharing, status.setup.screenRequest == nil, status.setup.trustedSession == nil else {
                return finish(item,"failed","End screen sharing and resolve pending screen requests first.")
            }
            let permissions = try await item.hub.screenPermissions()
            guard permissions.screenRecording, permissions.accessibility, permissions.postEvent else {
                return finish(item,"failed","Open Mac permissions to check Accessibility and Screen Recording.")
            }
            item.reserving = true
            var reservation = ["providerRevision":item.goal.revision]
            if let handoffId = item.goal.handoffId { reservation["handoffId"] = handoffId }
            _ = try await send(item,"reserve",reservation)
            guard ready, let window = web?.window, window.isKeyWindow, window.attachedSheet == nil else {
                return finish(item,"stopped","Return to Luma to start an app task.")
            }
            item.timeout = Task { @MainActor [weak self, weak item] in
                do { try await Task.sleep(for:.seconds(42)) } catch { return }
                if let item { self?.finish(item,"stopped","The confirmation expired. Start again when ready.") }
            }
            let alert = NSAlert()
            if item.goal.handoffId != nil {
                alert.messageText = "Press this button once?"
                alert.informativeText = "Luma will press the button once if the app name matches and exactly one button has the requested title. Luma checks this on your Mac without sending control labels or screen images to your AI.\n\nSwitch to the intended window on your main display during the countdown. You can stop from the floating controls."
            } else {
                alert.messageText = "Work in one app window?"
                alert.informativeText = "Your chosen AI receives the task, app name and eligible control labels. It can press ordinary controls, including buttons that change data. No screen images are sent. Handle private steps yourself.\n\nSwitch to the intended window on your main display during the countdown. Pause or stop from the floating controls."
            }
            let scroll = NSScrollView(frame:NSRect(x:0,y:0,width:286,height:74))
            let prompt = NSTextView(frame:scroll.bounds)
            prompt.string = item.goal.text
            prompt.font = .systemFont(ofSize:13)
            prompt.isEditable = false
            prompt.isVerticallyResizable = true
            prompt.setAccessibilityLabel("Proposed app task")
            scroll.hasVerticalScroller = true
            scroll.documentView = prompt
            alert.accessoryView = scroll
            alert.addButton(withTitle:"Cancel")
            alert.addButton(withTitle:"Start in 5 seconds")
            sheet = alert.window
            let consent = await alert.beginSheetModal(for:window)
            guard run === item else { return }
            sheet = nil
            item.timeout?.cancel()
            guard consent == .alertSecondButtonReturn else { return finish(item,"stopped","App task cancelled.") }
            try display()
            try await countdown(item)
            try await launch(item)
        } catch {
            finish(item,"failed","Check Luma intelligence and Mac permissions. End any screen or terminal session first.")
        }
    }
    private func countdown(_ item:Run) async throws {
        for step in (1...5).reversed() {
            guard run === item, ready else { throw CancellationError() }
            let action = item.application.isEmpty ? "Switch to the app" : "Return to "+item.application
            show(item,"countdown",action+" · "+String(step)+"s")
            try await Task.sleep(for:.seconds(1))
            guard visible(item) else { throw CancellationError() }
        }
    }
    private func launch(_ item:Run) async throws {
        guard visible(item), let app = NSWorkspace.shared.frontmostApplication,
              app.processIdentifier != getpid(), app.activationPolicy == .regular,
              let name = app.localizedName?.precomposedStringWithCanonicalMapping else {
            return finish(item,"failed","Focus an ordinary app window during the countdown.")
        }
        item.target = app
        watch(item)
        show(item,"countdown","Checking the focused window…")
        let goal = item.goal
        let result: Result
        do {
            let preview = try await send(item,"preview")
            guard visible(item), app.isActive, !app.isTerminated, preview.application == name,
                  let scope = preview.scope, scope.utf8.count == 64 else { throw CancellationError() }
            item.application = name
            result = try await send(item,"goal",["text":goal.text,"chatId":goal.chatId,
                "scope":scope,"application":name,"providerRevision":goal.revision])
        } catch {
            return finish(item,"failed","Choose a supported app on the main display. Close private dialogs and keep its window focused.")
        }
        try apply(result,item)
        guard run === item else { return }
        item.heartbeat = Task { @MainActor [weak self, weak item] in
            while !Task.isCancelled {
                do { try await Task.sleep(for:.seconds(1)) } catch { return }
                guard let self, let item, self.run === item else { return }
                guard self.visible(item) else { return self.stop() }
                let version = item.revision
                do {
                    let status = try await self.send(item,"heartbeat")
                    if version == item.revision, !item.changing { try self.apply(status,item) }
                } catch {
                    self.finish(item,"failed","Lost the connection to the app task. Check the window before trying again.")
                    return
                }
            }
        }
    }
    private func watch(_ item:Run) {
        item.monitor = Task { @MainActor [weak self,weak item] in
            while !Task.isCancelled {
                do { try await Task.sleep(for:.milliseconds(200)) } catch { return }
                guard let self, let item, self.run === item else { return }
                guard self.visible(item) else { return self.stop() }
                if !item.changing && item.stage == "running" && item.target?.isActive != true {
                    self.changeControl()
                }
            }
        }
    }
    private func apply(_ result:Result, _ item:Run) throws {
        guard let work = result.work, item.goal.chatId == work.chatId else { throw CancellationError() }
        switch work.stage {
        case "running","waiting": show(item,work.stage,work.detail)
        case "failed","complete","stopped": finish(item,work.stage,work.detail)
        default: throw CancellationError()
        }
    }
    @objc private func changeControl() {
        guard let item = run, visible(item), !item.changing, ["waiting","running"].contains(item.stage) else { return }
        let resume = item.stage == "waiting"
        item.changing = true
        item.revision += 1
        handoff.isEnabled = false
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                if resume {
                    try await self.countdown(item)
                    guard item.target?.isActive == true else { return self.finish(item,"stopped","The original app is no longer focused.") }
                }
                guard self.visible(item) else { throw CancellationError() }
                let result = try await self.send(item,resume ? "resumeGoal" : "takeover")
                item.changing = false
                item.revision += 1
                try self.apply(result,item)
            } catch { self.finish(item,"failed","The app task ended. Check the foreground window.") }
        }
    }
    private func emit(_ chat:String, _ stage:String, _ detail:String, _ app:String = "") {
        guard local else { return }
        let result = ["chatId":chat,"stage":stage,"detail":detail,"application":app]
        web?.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('lumaAppTask',{detail:result}))",
            arguments:["result":result],in:nil,in:.page,completionHandler:nil)
    }
    private func show(_ item:Run, _ stage:String, _ detail:String) {
        guard run === item else { return }
        if item.stage == stage && item.detail == detail { return }
        item.stage = stage
        item.detail = detail
        title.stringValue = item.application.isEmpty ? "Luma · App task" : "Luma · "+item.application
        subtitle.stringValue = detail
        subtitle.toolTip = detail
        handoff.title = stage == "waiting" ? "Resume" : "Pause"
        handoff.isEnabled = !item.changing && ["waiting","running"].contains(stage)
        emit(item.goal.chatId,stage,detail,item.application)
    }
    @objc func stop() {
        if let item = run { finish(item,"stopped","App task stopped.") }
    }
    private func release(_ item:Run) {
        Task { _ = try? await item.hub.appTask(["op":"stopGoal","id":item.id]) }
    }
    private func finish(_ item:Run, _ stage:String, _ detail:String) {
        guard run === item else { return }
        run = nil
        item.monitor?.cancel()
        item.heartbeat?.cancel()
        item.timeout?.cancel()
        if let sheet, let parent = sheet.sheetParent { parent.endSheet(sheet,returnCode:.cancel) }
        sheet = nil
        guard let ending = panel, stage != "complete" else {
            if item.reserving { release(item) }
            panel?.orderOut(nil)
            panel = nil
            emit(item.goal.chatId,stage,detail,item.application)
            return
        }
        // Keep an explicit indicator until the host acknowledges Stop. If the
        // local connection breaks, no more heartbeats can renew the 5s lease.
        stopping = true
        handoff.isEnabled = false
        cancel.isEnabled = false
        subtitle.stringValue = "Stopping app task…"
        Task { @MainActor in
            let request = ["op":"stopGoal","id":item.id]
            if (try? await item.hub.appTask(request)) == nil {
                subtitle.stringValue = "Waiting for controls to expire…"
                try? await Task.sleep(for:.seconds(6))
            }
            ending.orderOut(nil)
            panel = nil
            stopping = false
            emit(item.goal.chatId,stage,detail,item.application)
        }
    }
    private func display() throws {
        guard let area = NSScreen.screens.first?.visibleFrame, area.width >= 436 else { throw CancellationError() }
        let frame = NSRect(x:area.minX+14,y:area.maxY-78,width:406,height:64)
        let panel = NSPanel(contentRect:frame,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.canHide = false
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary,.stationary,.ignoresCycle]
        let glass = NSVisualEffectView(frame:NSRect(origin:.zero,size:frame.size))
        glass.material = .hudWindow
        glass.state = .active
        glass.wantsLayer = true
        glass.layer?.cornerRadius = 15
        glass.layer?.masksToBounds = true
        title.frame = NSRect(x:14,y:33,width:211,height:20)
        title.font = .systemFont(ofSize:14,weight:.semibold)
        subtitle.frame = NSRect(x:14,y:12,width:211,height:19)
        subtitle.font = .systemFont(ofSize:12)
        for text in [title,subtitle] {
            text.lineBreakMode = .byTruncatingTail
            text.maximumNumberOfLines = 1
            glass.addSubview(text)
        }
        for button in [handoff,cancel] {
            button.target = self
            button.bezelStyle = .rounded
            glass.addSubview(button)
        }
        handoff.frame = NSRect(x:228,y:14,width:90,height:36)
        handoff.action = #selector(changeControl)
        cancel.title = "Stop"
        cancel.frame = NSRect(x:320,y:14,width:77,height:36)
        cancel.action = #selector(stop)
        cancel.hasDestructiveAction = true
        cancel.setAccessibilityLabel("Stop local app task")
        cancel.isEnabled = true
        panel.contentView = glass
        self.panel = panel
        panel.orderFrontRegardless()
    }
}
