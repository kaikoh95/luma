import WebKit
import Carbon.HIToolbox

// Synthetic, offline dashboard. No app launch, URL registration or live hub required.
@main
@MainActor
struct NavigationTests {
    typealias Screen = DashboardNavigation.Screen

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                try await run()
                exit(EXIT_SUCCESS)
            } catch {
                FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
                exit(EXIT_FAILURE)
            }
        }
        app.run()
    }

    private final class PanelTarget: NSObject {
        var opened = 0
        @objc func openPanel() { opened += 1 }
    }

    static func checkPanelMenu() {
        let target = PanelTarget()
        let menu = NSMenu()
        menu.addItem(DashboardNavigation.panelMenuItem(target: target, action: #selector(PanelTarget.openPanel)))
        for modifiers: NSEvent.ModifierFlags in [[], [.command, .shift], .command] {
            let key = modifiers.contains(.shift) ? "L" : "l"
            let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers,
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: 0, context: nil,
                characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: UInt16(kVK_ANSI_L))!
            precondition(menu.performKeyEquivalent(with: event) == (modifiers == .command))
        }
        precondition(target.opened == 1)
    }

    static func checkRecordingMenus() {
        let target = PanelTarget()
        let menu = NSMenu()
        let item = DashboardNavigation.recordingMenuItem(target: target, action: #selector(PanelTarget.openPanel))
        menu.addItem(item)
        precondition(!item.isHidden)
        for modifiers: NSEvent.ModifierFlags in [[], .shift, .command, [.command, .shift]] {
            let key = modifiers.contains(.shift) ? "R" : "r"
            let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers,
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: 0, context: nil,
                characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: UInt16(kVK_ANSI_R))!
            precondition(menu.performKeyEquivalent(with: event) == (modifiers == [.command, .shift]))
        }
        precondition(target.opened == 1)
    }

    // Exercise the normal AppKit -> WebKit path in a hidden, offline window.
    // These events go only to the test window. Never post to the OS or tmux.
    static func checkTerminalKeys(_ view: WKWebView) async throws {
        let window = NSWindow(contentRect:view.frame, styleMask:.borderless, backing:.buffered, defer:false)
        window.contentView = view
        defer { window.contentView = nil }
        precondition(!window.isVisible && window.makeFirstResponder(view))
        _ = try await view.evaluateJavaScript("""
            window.keyEvents = []
            const fixture = document.createElement('section')
            fixture.innerHTML = '<pre tabindex="0" id="output"></pre><textarea id="typing"></textarea><input id="other">'
            fixture.onkeydown = e => {
                if (e.isTrusted && e.target === document.activeElement)
                    keyEvents.push([e.target.id, e.metaKey?'Cmd':e.altKey?'Option':e.ctrlKey?'Ctrl':'', e.key].join(':'))
                e.preventDefault()
            }
            document.body.append(fixture)
            """)
        let keys: [(Int, Int, NSEvent.ModifierFlags, String)] = [
            (kVK_LeftArrow, NSLeftArrowFunctionKey, .command, "Cmd:ArrowLeft"),
            (kVK_RightArrow, NSRightArrowFunctionKey, .command, "Cmd:ArrowRight"),
            (kVK_UpArrow, NSUpArrowFunctionKey, .command, "Cmd:ArrowUp"),
            (kVK_DownArrow, NSDownArrowFunctionKey, .command, "Cmd:ArrowDown"),
            (kVK_Delete, 127, .command, "Cmd:Backspace"),
            (kVK_Space, 32, .control, "Ctrl: "),
            (kVK_LeftArrow, NSLeftArrowFunctionKey, .option, "Option:ArrowLeft"),
            (kVK_RightArrow, NSRightArrowFunctionKey, .option, "Option:ArrowRight"),
            (kVK_Delete, 127, .option, "Option:Backspace")
        ]
        for target in ["output","typing","other"] {
            _ = try await view.evaluateJavaScript("keyEvents.length = 0; document.getElementById('\(target)').focus()")
            for (code,scalar,modifier,_) in keys {
                let characters = String(Unicode.Scalar(scalar)!)
                let flags = scalar < 256 ? modifier : modifier.union([.numericPad,.function])
                let event = NSEvent.keyEvent(with:.keyDown, location:.zero, modifierFlags:flags,
                    timestamp:ProcessInfo.processInfo.systemUptime, windowNumber:window.windowNumber, context:nil,
                    characters:characters, charactersIgnoringModifiers:characters, isARepeat:false, keyCode:UInt16(code))!
                if modifier == .command && window.performKeyEquivalent(with:event) { continue }
                window.sendEvent(event)
            }
            let expected = keys.map { target + ":" + $0.3 }
            var delivered: [String] = []
            for _ in 0..<50 {
                delivered = try await view.evaluateJavaScript("keyEvents") as? [String] ?? []
                if delivered.count >= keys.count { break }
                try await Task.sleep(for:.milliseconds(20))
            }
            precondition(delivered == expected, "Modified keys must reach only the focused WebKit control")
        }
        _ = try await view.evaluateJavaScript("fixture.remove(); delete window.keyEvents")
        print("PASS Keyboard · Cmd arrows and Backspace, Option arrows and Backspace, Ctrl Space and focus transfer")
    }

    // Native WebKit used to stretch the actions grid to the viewport limit.
    // Chromium alone doesn't reproduce this when a popover enters the top layer.
    static func checkComposerMenu(_ view: WKWebView) async throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let css = try String(contentsOf: root.appendingPathComponent("../web/conductor.css"), encoding: .utf8)
        let compact = try await view.callAsyncJavaScript("""
            const sheet = new CSSStyleSheet()
            sheet.replaceSync(css)
            document.adoptedStyleSheets.push(sheet)
            const tools = document.createElement('div')
            tools.id = 'composer'
            tools.innerHTML = '<div class="la-tools"><div class="la-extras" popover="manual">' +
              '<button>Settings</button><button>Attach</button><button>Draw</button><button>Reference</button></div></div>'
            document.body.append(tools)
            const menu = tools.querySelector('.la-extras')
            menu.style.maxHeight = (innerHeight - 24) + 'px'
            menu.style.top = '12px'
            menu.showPopover?.()
            const fits = () => [...menu.children].every(item => item.offsetHeight >= 44 && item.offsetHeight <= 64)
              && menu.offsetHeight <= menu.children.length * 64 + 30
            const full = fits()
            menu.lastChild.remove()
            const fewer = fits()
            tools.remove()
            document.adoptedStyleSheets.pop()
            return full && fewer
            """, arguments: ["css": css], contentWorld: .page)
        guard compact as? Bool == true else { throw StartupError("More actions must fit its visible rows.") }
    }

    static func checkPreviewFiles(in dir: URL) throws {
        for (name, limitKiB) in [("script.TSX", 512), ("records.json", 512), ("file.PDF", 32768),
                                  ("image.webp", 32768), ("audio.m4a", 524288), ("video.mp4", 524288)] {
            let url = dir.appendingPathComponent(name)
            try Data().write(to: url)
            precondition(!WorkPreviewPicker.isDocument(url))
            let file = try FileHandle(forWritingTo: url)
            defer { try? file.close() }
            // Sparse fixtures exercise boundary checks without reading or writing media.
            try file.truncate(atOffset: UInt64(limitKiB) * 1024)
            precondition(WorkPreviewPicker.isDocument(url), name)
            try file.truncate(atOffset: UInt64(limitKiB) * 1024 + 1)
            precondition(!WorkPreviewPicker.isDocument(url), name)
        }
        let unknown = dir.appendingPathComponent("unknown.zip")
        try Data([1]).write(to: unknown)
        precondition(!WorkPreviewPicker.isDocument(unknown))
        let alias = dir.appendingPathComponent("hardlink.pdf")
        try FileManager.default.linkItem(at: unknown, to: alias)
        precondition(!WorkPreviewPicker.isDocument(alias))
        precondition(!WorkPreviewPicker.isDocument(URL(string: "file://example.invalid/a.pdf")!))
        precondition(!WorkPreviewPicker.isDocument(URL(string: "https://example.invalid/a.pdf")!))
    }

    // Use WebKit's actual selector engine and an isolated content world. Replay
    // synthetic event records only, never dispatch a real file input click.
    static func checkPreviewGesture(_ view: WKWebView) async throws {
        let result = try await view.callAsyncJavaScript("""
            const dom = globalThis.document, location = {href: globalThis.location.href}
            const main = dom.createElement('main')
            main.dataset.page = 'home'
            main.innerHTML = '<section id="work-preview"><div class="wp-stage">' +
              '<button id="work-preview-choose">Choose file</button><input id="work-preview-file" type=file hidden></div></section>'
            dom.body.append(main)
            let click, now = 0
            const document = {hasFocus: () => true, querySelector: s => dom.querySelector(s),
                addEventListener: (name, fn) => { if (name === 'click') click = fn }}
            const performance = {now: () => now};
            \(WorkPreviewPicker.gesture)
            const button = main.querySelector('button'), file = main.querySelector('input')
            const expect = (value, selected = false) => {
                if (takeWorkPreview(selected) !== value) throw Error('Unexpected picker decision')
            }
            function choose(trusted = true, marker = true) {
                click({target:button, isTrusted:trusted, button:0})
                file.dataset.choosing = String(marker)
                click({target:file, isTrusted:false})
            }
            expect('chat')
            choose(false); expect('deny')
            choose(true, false); expect('deny')
            choose(); now += 5000; expect('deny')
            choose(); expect('preview'); expect('preview', true); expect('deny', true)
            main.dataset.page = 'chat'
            choose(); expect('preview'); delete file.dataset.choosing; expect('deny', true)
            expect('chat')
            file.multiple = true; choose(); expect('deny'); file.multiple = false
            choose(); expect('preview'); main.dataset.page = 'notes'; expect('deny', true)
            main.dataset.page = 'chat'
            choose(); expect('preview'); file.replaceWith(file.cloneNode()); expect('deny', true)
            main.remove()
            return true
            """, contentWorld: WorkPreviewPicker.world)
        precondition(result as? Bool == true)
        let isolated = try await view.evaluateJavaScript("typeof globalThis.takeWorkPreview")
        precondition(isolated as? String == "undefined")
    }

    // Run the production listener against WebKit's real DOM in an isolated
    // world. Synthetic records never navigate the view or launch a browser.
    static func checkDashboardLinks(_ view: WKWebView) async throws {
        let latest = "https://github.com/kaikoh95/luma/releases/latest"
        let allowed = [latest, "https://github.com/kaikoh95/luma/tree/main/ios", "https://github.com/kaikoh95/luma/tree/main/android"] + [
            "Luma-macOS-arm64.dmg", "Luma-Windows-x64.zip", "Luma-Linux-x64.tar.gz", "Luma-Linux-arm64.tar.gz"
        ].map { latest + "/download/" + $0 }
        precondition(Set(DashboardLink.releases) == Set(allowed))
        precondition(allowed.allSatisfy { DashboardLink.accepts(URL(string: $0)!) })
        precondition(!DashboardLink.accepts(DashboardLink.install))
        for method in ["passkey", "password", "google"] {
            precondition(DashboardLink.accepts(URL(string: "https://kaikoh.io/account#" + method)!))
            precondition(!DashboardLink.accepts(URL(string: "https://kaikoh.io/account#" + method + "?x")!))
        }
        let world = WKContentWorld.world(name: "LumaBrowserLink")
        let result = try await view.callAsyncJavaScript("""
            const dom = globalThis.document, host = dom.createElement('section')
            host.innerHTML = '<div id="install-page"><a data-release><b>Download</b></a></div>' +
                '<dialog id="dialog" open><div id="modal"><div class="modal-body"><a id="link-release">GitHub</a></div></div></dialog>' +
                '<a href="/install" rel="noreferrer">Install the app</a><a data-release>Other link</a>'
            dom.body.append(host)
            const [install, dialog, localLink, other] = host.querySelectorAll('a')
            let click, now = 0
            const document = {hasFocus: () => true, addEventListener: (name, fn) => { if (name === 'click') click = fn }}
            const performance = {now: () => now};
            \(DashboardLink.gesture)
            function expect(link, accepted, trusted = true) {
                click({target:link.firstElementChild || link, isTrusted:trusted, button:0})
                if (takeDashboardLink(link.href) !== accepted || takeDashboardLink(link.href))
                    throw Error('Unexpected dashboard link decision: ' + link.href)
            }
            for (const link of [install, dialog, other]) {
                link.target = '_blank'
                link.rel = 'noopener noreferrer'
                for (const href of allowed) {
                    link.href = href
                    expect(link, link !== other)
                }
                for (const href of [latest + '?x=1', latest + '#download', latest + '/', latest + '/download/Luma-macOS-arm64.zip',
                                    latest.replace('latest','tag/v1.0.0'), latest.replace('github.com/','github.com/other/'), latest.replace('https:','http:')]) {
                    link.href = href
                    expect(link, false)
                }
            }
            install.href = latest
            expect(install, false, false)
            install.rel = 'noopener'; expect(install, false); install.rel = 'noopener noreferrer'
            install.target = '_self'; expect(install, false); install.target = '_blank'
            click({target:install, isTrusted:true, button:0})
            install.href = allowed[1]
            if (takeDashboardLink(install.href)) throw Error('Accepted a changed download')
            click({target:install, isTrusted:true, button:0})
            now += 3000
            if (takeDashboardLink(install.href)) throw Error('Accepted an expired click')
            expect(localLink, true)
            expect(localLink, false, false)
            localLink.href = '/install?download=1'; expect(localLink, false)
            host.insertAdjacentHTML('beforeend', '<div id="app"><aside><div id="account-panel"><a id="account-support" target="_blank" rel="noopener noreferrer"><b>Buy me a coffee</b></a></div></aside></div>')
            const support = host.querySelector('#account-support')
            support.href = 'https://buymeacoffee.com/kaikoh'
            expect(support, true)
            expect(support, false, false)
            host.insertAdjacentHTML('beforeend', '<section id="workspace-account"><section id="passport-settings"><ul><li data-method="google"><a target="_blank" rel="noopener noreferrer" href="https://kaikoh.io/account#google"><span>Manage Google</span></a></li></ul></section></section>')
            const method = host.querySelector('#passport-settings a')
            expect(method, true)
            expect(method, false, false)
            method.href = 'https://kaikoh.io/account#password'
            expect(method, false)
            method.href = 'https://example.org/account#google'
            expect(method, false)
            support.href += '?tracking=true'
            expect(support, false)
            host.remove()
            return true
            """, arguments: ["latest":latest, "allowed":allowed], contentWorld: world)
        precondition(result as? Bool == true)
        let isolated = try await view.evaluateJavaScript("typeof globalThis.takeDashboardLink")
        precondition(isolated as? String == "undefined")
        print("PASS Install page · four exact downloads, GitHub, trusted clicks and local navigation")
    }

    // Keep real voice hardware and TCC completely outside this fixture.
    static func checkVoiceGesture(_ view: WKWebView) async throws {
        let origin = LocalServer.origin
        let body: [String:Any] = ["op":"start","call":UUID().uuidString,"turn":1]
        let message = VoiceCall.Message(body, frame:origin, page:origin, main:true)
        precondition(message?.turn.number == 1)
        let turn = message!.turn
        let next = VoiceCall.Turn(call:turn.call, number:2)
        let session = VoiceCall.Session(turn)
        precondition(!session.suspend() && !session.resume() && !session.advance(next))
        session.approve()
        precondition(session.suspend() && !session.suspend())
        precondition(session.latest == turn && session.state == .suspended)
        precondition(session.resume() && !session.resume() && session.latest == turn)
        precondition(!session.advance(turn) && !session.advance(.init(call:UUID().uuidString, number:2)))
        // An in-flight listen that crosses a hide is consumed without ever
        // activating the mic. The dashboard requests a new turn after resume.
        precondition(session.suspend() && session.advance(next))
        precondition(session.state == .suspended && session.latest == next)
        precondition(session.resume() && !session.advance(next))
        precondition(session.advance(.init(call:turn.call, number:3)))
        precondition(session.state == .approved)
        print("PASS Voice · approved call survives hide, repeated notifications and stale listens")
        precondition(VoiceCall.Message(body, frame:origin, page:origin, main:false) == nil)
        for url in [origin.appendingPathComponent("linked"), origin.appendingPathComponent("install"),
                    URL(string:"https://example.invalid/")!] {
            precondition(VoiceCall.Message(body, frame:url, page:origin, main:true) == nil)
            precondition(VoiceCall.Message(body, frame:origin, page:url, main:true) == nil)
        }
        for mutation in [["op":"other"],["call":"invalid"],["turn":0],["audio":"unused"]] as [[String:Any]] {
            let invalid = body.merging(mutation) { _,new in new }
            precondition(VoiceCall.Message(invalid, frame:origin, page:origin, main:true) == nil)
        }
        let result = try await view.callAsyncJavaScript("""
            const button=globalThis.document.createElement('button')
            button.dataset.voiceStart=''
            globalThis.document.body.append(button)
            let click,now=0
            const performance={now:()=>now}
            const document={hasFocus:()=>true,hidden:false,addEventListener:(name,fn)=>{if(name==='click') click=fn}};
            \(VoiceCall.gesture)
            const event={target:button,button:0,isTrusted:true}
            function check(expected){
              if(globalThis.takeActivation()!==expected) throw Error('Unexpected activation decision')
            }
            check(false)
            click({...event,isTrusted:false});check(false)
            click({...event,button:1});check(false)
            click({...event,defaultPrevented:true});check(false)
            button.disabled=true;click(event);check(false)
            button.disabled=false;click(event);check(true);check(false)
            click(event);now=4000;check(false)
            document.hidden=true;click(event);check(false)
            document.hidden=false;delete button.dataset.voiceStart;click(event);check(false)
            button.remove()
            return true
            """, contentWorld: WKContentWorld.world(name:"VoiceCallTest"))
        precondition(result as? Bool == true)
        let isolated = try await view.evaluateJavaScript("typeof globalThis.takeActivation")
        precondition(isolated as? String == "undefined")
        print("PASS Voice · main-frame dashboard, one trusted click, isolated from page scripts")
    }

    static func checkAgentWindow() throws {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame:.zero, configuration:config)
        let controller = AgentWindow()
        let name = "Test-Agent-" + UUID().uuidString
        defer { NSWindow.removeFrame(usingName:name) }
        func make() -> NSWindow {
            let result = NSWindow(contentRect:NSRect(x:30,y:70,width:850,height:610),
                                  styleMask:[.titled,.resizable,.closable], backing:.buffered, defer:false)
            result.contentMinSize = NSSize(width:780,height:600)
            result.isReleasedWhenClosed = false
            return result
        }
        let window = make()
        window.center()
        precondition(window.setFrameAutosaveName(name))
        let frame = window.frame, minimum = window.contentMinSize
        let area = NSScreen.main?.visibleFrame ?? NSRect(x:0,y:0,width:1280,height:800)
        controller.install(in:view,window:window)
        precondition(!controller.pin(in:.zero))
        precondition(window.level == .normal && window.frame == frame)
        guard controller.pin(in:area) else { throw StartupError("Could not pin the synthetic window.") }
        precondition(window.frameAutosaveName.isEmpty)
        precondition(controller.pinned && window.level == .floating && window.frame.width < 450)
        precondition(window.frame.height == min(frame.height,area.height) && area.contains(window.frame))
        precondition(!controller.pin(in:area))
        let initial = window.frame.size
        func drag(to size:NSSize) {
            NotificationCenter.default.post(name:NSWindow.willStartLiveResizeNotification,object:window)
            window.setFrame(NSRect(x:area.minX,y:area.minY,width:size.width,height:size.height),display:false)
            NotificationCenter.default.post(name:NSWindow.didEndLiveResizeNotification,object:window)
        }
        drag(to:NSSize(width:480,height:initial.height))
        controller.restore()
        // A horizontal drag keeps height tracking the dashboard. A vertical
        // drag then overrides height until this controller goes away.
        let shorter = NSRect(x:frame.minX,y:frame.minY,width:frame.width,height:frame.height-8)
        window.setFrame(shorter,display:false)
        precondition(controller.pin(in:area))
        precondition(window.frame.width == 480 && window.frame.height == min(shorter.height,area.height))
        drag(to:NSSize(width:480,height:window.frame.height-16))
        let resized = window.frame.size
        controller.restore()
        window.setFrame(frame,display:false)
        let compact = NSRect(x:area.minX,y:area.minY,width:410,height:resized.height-8)
        precondition(controller.pin(in:compact))
        precondition(window.frame == compact)
        controller.restore()
        precondition(controller.pin(in:area))
        precondition(window.frame.size == resized && area.contains(window.frame))
        // If the app exits abruptly during a call, a fresh window still sees
        // only the regular frame. This never reads the installed app's key.
        let next = make()
        precondition(next.setFrameUsingName(name, force:true))
        precondition(next.level == .normal && abs(next.frame.width-frame.width)<2)
        controller.restore()
        precondition(!controller.pinned && window.level == .normal && window.frameAutosaveName == name)
        precondition(window.contentMinSize == minimum && window.frame == frame)
        for notice in [NSWindow.willEnterFullScreenNotification, NSWindow.willCloseNotification] {
            precondition(controller.pin(in:area))
            NotificationCenter.default.post(name:notice,object:window)
            precondition(!controller.pinned && window.level == .normal && window.frame == frame)
        }
        _ = window.setFrameAutosaveName("")
        let relaunch = make()
        precondition(relaunch.setFrameAutosaveName(name))
        precondition(relaunch.level == .normal && abs(relaunch.frame.width-frame.width)<2)
        let fresh = AgentWindow()
        let freshConfig = WKWebViewConfiguration()
        freshConfig.websiteDataStore = .nonPersistent()
        let freshView = WKWebView(frame:.zero, configuration:freshConfig)
        fresh.install(in:freshView,window:relaunch)
        precondition(fresh.pin(in:area) && relaunch.frame.size == initial)
        fresh.restore()
        _ = relaunch.setFrameAutosaveName("")
        print("PASS Luma panel · dashboard height, session-only resizing, display limits and regular frame restoration")
    }

    static func checkLocalTask(_ page:WKWebView) async throws {
        let body = ["op":"goal","chatId":UUID().uuidString.lowercased(),
                    "providerRevision":UUID().uuidString.lowercased(),"text":" Select the List tab "]
        precondition(LocalAppTask.Goal(body)?.text == "Select the List tab")
        for edit in [["op":"activate"],["chatId":"other"],["providerRevision":"changed"],
                     ["text":"one\ntwo"],["text":String(repeating:"a",count:1001)],["frame":"image"]] {
            precondition(LocalAppTask.Goal(body.merging(edit) { _,new in new }) == nil)
        }
        // Replay the isolated gesture script alone. Neither a background page
        // nor a voice or float button can authorize inspection of a window.
        let gesture = try await page.callAsyncJavaScript("""
            const node = globalThis.document.createElement('button')
            globalThis.document.body.append(node)
            let click
            const document = {hasFocus:()=>true,hidden:false,addEventListener:(name,fn)=>{click=fn}};
            \(DashboardGesture.script(button:"data-luma-app-task"))
            const test = (expected, isTrusted = true) => {
                click({target:node,button:0,isTrusted})
                if (globalThis.takeActivation()!==expected || globalThis.takeActivation())
                    throw Error("Wrong local-task intent")
            }
            node.dataset.lumaFloat='';test(false)
            node.dataset.voiceStart='';test(false)
            node.dataset.lumaAppTask='';test(false,false);test(true)
            document.hidden=true;test(false)
            node.remove()
            return true
            """,contentWorld:WKContentWorld.world(name:"LocalAppTaskTest"))
        precondition(gesture as? Bool == true)
        print("PASS Local app task · single-line goal, scope, trusted click isolation and no gesture replay")
    }

    static func run() async throws {
        let names = ["home", "overview", "chats", "browsers", "desktops", "beams", "pool", "goals", "clipboard", "schedules", "workflows", "activity", "notes", "universes", "advanced",
                     "usage", "settings", "account", "install", "tailscale", "pair", "join"]
        precondition(Set(Screen.allCases.map(\.rawValue)) == Set(names))
        for name in names {
            precondition(Screen(url: URL(string: "luma://open/" + name)!)?.rawValue == name)
        }
        precondition(Screen(url: URL(string: "luma://open/accounts")!) == .pool)
        precondition(Screen(url: URL(string: "luma://open/remotes")!) == .browsers)
        precondition(Screen(url: URL(string: "luma://open/remotes/browsers")!) == .browsers)
        precondition(Screen(url: URL(string: "luma://open/remotes/beams")!) == .beams)
        precondition(Screen(url: URL(string: "luma://open/remotes/desktops")!) == .desktops)
        precondition(Screen(url: URL(string: "luma://open/settings/account")!) == .account)
        precondition(Screen(url: URL(string: "luma://open/settings/accounts")!) == .pool)
        precondition(Screen(url: URL(string: "luma://open/settings/machine-pool")!) == .pool)
        precondition(Screen(url: URL(string: "luma://open/history")!) == .activity)
        precondition(Screen(url: URL(string: "luma://open/settings/history")!) == .activity)
        precondition(Screen(url: URL(string: "luma://open/settings/history?show=1")!) == nil)
        precondition(Screen(url: URL(string: "luma://open/accounts?show=1")!) == nil)
        let universe = LocalServer.origin.appendingPathComponent("universes")
        let node = universe.appendingPathComponent("00000000-0000-4000-8000-000000000601")
        precondition(DashboardNavigation.isDashboard(universe))
        precondition(DashboardNavigation.isDashboard(node))
        precondition(DashboardNavigation.isDashboard(universe.appendingPathComponent("system")))
        precondition(!DashboardNavigation.isDashboard(universe.appendingPathComponent("unknown")))
        precondition(!DashboardNavigation.isDashboard(URL(string: node.absoluteString + "?open=1")))
        checkPanelMenu()
        checkRecordingMenus()
        let shortcuts = DashboardNavigation.sidebar
        precondition(shortcuts.map(\.page) == [.chats, .browsers, .notes, .goals, .schedules, .workflows, .clipboard,
                                                .advanced, .universes, .pool, .pool, .usage, .overview])
        precondition(shortcuts.map(\.title) == ["Chats", "Remotes", "Notes", "Goals", "Schedules", "Workflows", "Clipboard",
                                                 "Advanced", "Universes", "Constellation", "Constellation", "Usage",
                                                 "Workspace Home"])
        let keys = shortcuts.map(\.key).filter { !$0.isEmpty }
        precondition(shortcuts.map(\.key) == ["1","2","3","4","5","6","7","","8","9","C","","H"] && Set(keys).count == keys.count,
                     "8 opens Universes and 9 Constellation, Advanced and Usage have an item and no key, and no key stands twice")
        precondition(shortcuts.contains { $0.page == .pool && $0.key == "C" } && !keys.contains("0"),
                     "the letter of Constellation stays, and a key equivalent 0 is nowhere in the list")
        let visible = shortcuts.filter { !$0.hidden }.map(\.page)
        precondition(visible.count == Set(visible).count && Set(visible) == Set(shortcuts.map(\.page)))
        precondition(shortcuts.filter(\.hidden).map(\.page) == [.pool] && shortcuts.filter(\.hidden).map(\.key) == ["C"])
        // The page opens an item by its detail, so an item without a key names its page.
        precondition(shortcuts.map(\.detail) == ["1","2","3","4","5","6","7","advanced","8","9","C","usage","H"])
        precondition(shortcuts.allSatisfy { $0.modifiers == .command })
        for invalid in [
            "luma://open", "luma://open/", "luma://open/actions", "luma://open/launch",
            "luma://open/workflows?run=1", "luma://open/workflows/start",
            "luma://open/browsers/new", "luma://open/browsers?url=example.org",
            "luma://open/remotes/desktops/start", "luma://open/remotes/desktops?target=mac",
            "luma://open/goals/", "luma://open/goals?", "luma://open/goals#", "luma://open/goals?run=1",
            "luma://open/pair?code=example", "luma://pair?url=example", "luma://open/join#code=example",
            "luma://open/%67oals", "luma://open/goals%2Fhome", "luma://open/../goals",
            "luma://name@open/home", "luma://open:8080/home", "luma://other/home", "https://open/home"
        ] {
            precondition(Screen(url: URL(string: invalid)!) == nil)
        }
        for route in ["linked", "linked/clipboard", "linked/goals"] {
            let url = LocalServer.origin.appendingPathComponent(route)
            precondition(LocalServer.linked(url) && DashboardNavigation.isDashboard(url))
        }
        precondition(!LocalServer.linked(LocalServer.origin.appendingPathComponent("linked-copy")))
        precondition(!LocalServer.linked(URL(string: "http://127.0.0.1:9044/linked/clipboard")))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("setup/tailscale")))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("setup")))
        precondition(!DashboardNavigation.isDashboard(DashboardLink.install))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("workflows")))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("overview")))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("browsers")))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("remotes")))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("remotes/browsers")))
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("remotes/desktops")))
        for id in ["new", UUID().uuidString] {
            let note = LocalServer.origin.appendingPathComponent("notes/" + id)
            precondition(DashboardNavigation.isDashboard(note))
            precondition(ChatFilePicker.allows(frame: note, page: note, main: true))
        }
        for path in ["notes/other", "notes/new/", "notes/new?source=chat", "notes/%6Eew", "notes/new#extra"] {
            precondition(!DashboardNavigation.isDashboard(URL(string: LocalServer.origin.absoluteString + path)))
        }
        precondition(!DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("install/windows")))
        let local = LocalServer.origin, linked = local.appendingPathComponent("linked")
        let other = URL(string: "https://example.invalid/settings")
        precondition(PermissionEntry.accepts("open", frame: local, page: local.appendingPathComponent("settings"), main: true))
        precondition(PermissionEntry.accepts("fullControl", frame: local, page: local, main: true))
        let paired = "controlInvite:" + UUID().uuidString + ":off"
        precondition(PermissionEntry.accepts(paired, frame: local, page: local, main: true))
        precondition(!PermissionEntry.accepts(paired, frame: linked, page: local, main: true))
        precondition(!PermissionEntry.accepts("fullControl:other", frame: local, page: local, main: true))
        precondition(PermissionEntry.code("controlInvite:" + UUID().uuidString)?.control == true)
        precondition(PermissionEntry.code(paired)?.control == false)
        precondition(!PermissionEntry.accepts("fullControl", frame: linked, page: local, main: true))
        precondition(!PermissionEntry.accepts("fullControl", frame: local, page: local, main: false))
        for invalid: Any in ["grant", "open ", ["op": "open"], ["request": "accessibility"], true] {
            precondition(!PermissionEntry.accepts(invalid, frame: local, page: local, main: true))
        }
        precondition(!PermissionEntry.accepts("open", frame: local, page: local, main: false))
        for bad in [linked, other, nil] {
            precondition(!PermissionEntry.accepts("open", frame: bad, page: local, main: true))
            precondition(!PermissionEntry.accepts("open", frame: local, page: bad, main: true))
        }
        precondition(ChatFilePicker.allows(frame: local, page: local.appendingPathComponent("home"), main: true))
        precondition(!ChatFilePicker.allows(frame: local, page: local, main: false))
        for invalid in [linked, other, nil, local.appendingPathComponent("install")] {
            precondition(!ChatFilePicker.allows(frame: invalid, page: local, main: true))
            precondition(!ChatFilePicker.allows(frame: local, page: invalid, main: true))
        }
        let manager = FileManager.default
        let dir = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try manager.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? manager.removeItem(at: dir) }
        let document = dir.appendingPathComponent("notes.MD")
        try Data("Sample".utf8).write(to: document)
        precondition(ChatFilePicker.isDocument(document))
        let link = dir.appendingPathComponent("link.md")
        try manager.createSymbolicLink(at: link, withDestinationURL: document)
        precondition(!ChatFilePicker.isDocument(link))
        let folder = dir.appendingPathComponent("folder.txt")
        try manager.createDirectory(at: folder, withIntermediateDirectories: false)
        precondition(!ChatFilePicker.isDocument(folder))
        let otherFile = dir.appendingPathComponent("sample.mov")
        try Data("Sample".utf8).write(to: otherFile)
        precondition(!ChatFilePicker.isDocument(otherFile))
        precondition(WorkPreviewPicker.isDocument(otherFile))
        precondition(!WorkPreviewPicker.isDocument(folder) && !WorkPreviewPicker.isDocument(link))
        try checkPreviewFiles(in: dir)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let page = WKWebView(frame: NSRect(x: 0, y: 0, width: 900, height: 640), configuration: config)
        let routes = DashboardNavigation()
        defer { routes.detach() }
        func load(_ url: URL) async throws {
            page.loadHTMLString("""
                <html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head>
                <body>Navigation test</body></html>
                """, baseURL: url)
            for _ in 0..<120 {
                try await Task.sleep(nanoseconds: 40_000_000)
                if !page.isLoading, page.url == url { return }
            }
            throw StartupError("Could not load the synthetic dashboard.")
        }
        func recorded() async throws -> [String] {
            try await page.evaluateJavaScript("window.seen || []") as? [String] ?? []
        }
        let script = """
            window.seen = []
            window.lumaNavigate = name => window.seen.push(name)
            for(const event of ['lumaReview','lumaHistory','lumaSchedules','lumaAgentSetup','lumaConductor'])
                window.addEventListener(event, () => window.seen.push(event))
            void 0
            """
        var expected: [String] = []
        func expect(_ name: String) async throws {
            expected.append(name)
            for _ in 0..<100 {
                try await Task.sleep(nanoseconds: 20_000_000)
                if try await recorded() == expected { return }
            }
            throw StartupError("Expected one navigation delivery for " + name)
        }

        routes.request(.screen(.pool))
        routes.request(.screen(.goals))
        try await load(LocalServer.origin)
        try await checkTerminalKeys(page)
        try await checkComposerMenu(page)
        try await checkPreviewGesture(page)
        try await checkDashboardLinks(page)
        try await checkVoiceGesture(page)
        try await checkLocalTask(page)
        try checkAgentWindow()
        routes.attach(page)
        try await Task.sleep(nanoseconds: 130_000_000)
        _ = try await page.evaluateJavaScript(script)
        try await expect("goals")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/goals')")
        routes.request(.screen(.chats))
        try await expect("chats")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/chats')")
        routes.request(.screen(.browsers))
        try await expect("browsers")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/remotes/browsers')")
        routes.request(.screen(.desktops))
        try await expect("desktops")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/remotes/desktops')")
        routes.request(.screen(.activity))
        try await expect("activity")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/activity')")
        routes.request(.screen(.workflows))
        try await expect("workflows")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/workflows')")
        routes.request(.screen(.install))
        try await expect("install")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/setup')")
        routes.request(.screen(.join))
        try await expect("join")
        routes.request(.screen(.usage))
        try await expect("usage")
        routes.request(.review)
        try await expect("lumaReview")
        routes.request(.history)
        try await expect("lumaHistory")
        routes.request(.schedules)
        try await expect("lumaSchedules")

        routes.detach()
        expected.removeAll()
        routes.request(.agentSetup)
        try await load(LocalServer.origin)
        routes.attach(page)
        try await Task.sleep(nanoseconds: 130_000_000)
        _ = try await page.evaluateJavaScript(script)
        try await expect("lumaAgentSetup")
        _ = try await page.evaluateJavaScript("document.body.insertAdjacentHTML('afterbegin','<div id=luma-agent hidden></div>')")
        routes.request(.conductor)
        try await Task.sleep(nanoseconds:140_000_000)
        guard try await recorded() == expected else { throw StartupError("Delivered a hotkey before the account was ready.") }
        _ = try await page.evaluateJavaScript("document.getElementById('luma-agent').hidden=false")
        try await expect("lumaConductor")

        routes.detach()
        routes.request(.screen(.settings))
        for url in [LocalServer.origin.appendingPathComponent("install"), URL(string: "http://127.0.0.1:9044/")!] {
            try await load(url)
            _ = try await page.evaluateJavaScript(script)
            routes.attach(page)
            try await Task.sleep(nanoseconds: 120_000_000)
            guard try await recorded().isEmpty else { throw StartupError("Delivered to a non-dashboard page.") }
            routes.detach()
        }
        expected.removeAll()
        try await load(LocalServer.origin.appendingPathComponent("linked/clipboard"))
        _ = try await page.evaluateJavaScript(script)
        routes.attach(page)
        try await expect("settings")
        routes.detach()
        routes.attach(page)
        try await Task.sleep(nanoseconds: 120_000_000)
        guard try await recorded() == expected else { throw StartupError("Repeated a delivered screen.") }
        print("Navigation URL allowlist, startup queue, warm delivery, reload, local dashboard and menu events passed.")
    }
}
