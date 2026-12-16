import WebKit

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

    static func run() async throws {
        let names = ["home", "chats", "pool", "goals", "clipboard", "schedules", "workflows", "activity", "notes", "advanced",
                     "usage", "settings", "install", "tailscale", "pair", "join"]
        precondition(Set(Screen.allCases.map(\.rawValue)) == Set(names))
        for name in names {
            precondition(Screen(url: URL(string: "luma://open/" + name)!)?.rawValue == name)
        }
        precondition(Screen(url: URL(string: "luma://open/accounts")!) == .pool)
        precondition(Screen(url: URL(string: "luma://open/settings/accounts")!) == .pool)
        precondition(Screen(url: URL(string: "luma://open/settings/machine-pool")!) == .pool)
        precondition(Screen(url: URL(string: "luma://open/history")!) == .activity)
        precondition(Screen(url: URL(string: "luma://open/settings/history")!) == .activity)
        precondition(Screen(url: URL(string: "luma://open/settings/history?show=1")!) == nil)
        precondition(Screen(url: URL(string: "luma://open/accounts?show=1")!) == nil)
        let shortcuts = DashboardNavigation.sidebar
        precondition(shortcuts.map(\.page) == [.chats, .notes, .goals, .schedules, .workflows, .clipboard,
                                                .advanced, .usage])
        precondition(shortcuts.map(\.title) == ["Chats", "Notes", "Goals", "Schedules", "Workflows", "Clipboard",
                                                 "Advanced", "Usage"])
        precondition(shortcuts.map(\.key) == ["1","2","3","4","5","6","7","0"])
        precondition(shortcuts.map(\.detail) == shortcuts.map(\.key))
        precondition(shortcuts.allSatisfy { $0.modifiers == .command })
        for invalid in [
            "luma://open", "luma://open/", "luma://open/actions", "luma://open/launch",
            "luma://open/workflows?run=1", "luma://open/workflows/start",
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
        precondition(DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("workflows")))
        precondition(!DashboardNavigation.isDashboard(LocalServer.origin.appendingPathComponent("install/windows")))
        let local = LocalServer.origin, linked = local.appendingPathComponent("linked")
        let other = URL(string: "https://example.invalid/settings")
        precondition(PermissionEntry.accepts("open", frame: local, page: local.appendingPathComponent("settings"), main: true))
        precondition(PermissionEntry.accepts("fullControl", frame: local, page: local, main: true))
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
            for(const event of ['lumaReview','lumaHistory','lumaSchedules','lumaAgentSetup'])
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
        try await checkPreviewGesture(page)
        routes.attach(page)
        try await Task.sleep(nanoseconds: 130_000_000)
        _ = try await page.evaluateJavaScript(script)
        try await expect("goals")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/goals')")
        routes.request(.screen(.chats))
        try await expect("chats")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/chats')")
        routes.request(.screen(.activity))
        try await expect("activity")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/activity')")
        routes.request(.screen(.workflows))
        try await expect("workflows")
        _ = try await page.evaluateJavaScript("history.pushState(null, '', '/workflows')")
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
