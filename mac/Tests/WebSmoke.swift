import WebKit

@MainActor
enum WebSmoke {
    static func check(_ hub: Hub) async throws {
        let frame = NSRect(x: 0, y: 0, width: 1160, height: 800)
        let window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        let title = "the page loads twice in WebKit and has state both times, with no # in its address"
        let keys = DashboardKey(dashboard: { $0?.path == "/" })
        keys.hub = hub
        let view = Dashboard.webView(frame: frame, timers: TimerBridge(), clipboard: ClipboardBridge(), store: .nonPersistent(), keys: keys)
        window.contentView = view
        defer { window.contentView = nil }
        let probe = WKUserScript(source: """
            window.lumaSmoke = {errors: [], gotState: false}
            window.addEventListener('error', e => lumaSmoke.errors.push(e.message))
            window.addEventListener('unhandledrejection', e => lumaSmoke.errors.push(String(e.reason)))
            const request = window.fetch.bind(window)
            window.fetch = async (...args) => {
                const answer = await request(...args)
                if (new URL(answer.url).pathname === '/v1/state') lumaSmoke.gotState = answer.ok
                return answer
            }
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        view.configuration.userContentController.addUserScript(probe)
        var loads = 0
        view.load(URLRequest(url: hub.dashboard))
        for _ in 0..<160 {
            try await Task.sleep(nanoseconds: 150_000_000)
            guard let status = try? await view.evaluateJavaScript("""
                ({
                    errors: window.lumaSmoke?.errors.length,
                    state: window.lumaSmoke?.gotState === true,
                    ready: document.readyState === 'complete',
                    composer: Boolean(document.querySelector('textarea,input,[contenteditable=true]')),
                    buttons: document.querySelectorAll('button').length,
                    bridge: Boolean(window.webkit?.messageHandlers?.lumaTimer && window.webkit?.messageHandlers?.lumaClipboard && window.webkit?.messageHandlers?.lumaMedia),
                    cleaned: !location.href.includes('#'),
                    old: window.lumaSmoke?.old === true,
                    fits: document.documentElement.scrollWidth <= innerWidth + 1
                })
            """) as? [String: Any] else { continue }
            if (status["errors"] as? Int ?? 0) > 0 {
                throw StartupError("Dashboard raised an error in WebKit.")
            }
            // The second load is asked for once the first has all it needs.
            if status["old"] as? Bool == true { continue }
            if loads == 0, status["state"] as? Bool == true, status["cleaned"] as? Bool == true,
               status["composer"] as? Bool == true {
                loads = 1
                _ = try await view.evaluateJavaScript("window.lumaSmoke.old = true")
                view.load(URLRequest(url: hub.dashboard, cachePolicy: .reloadIgnoringLocalCacheData))
                continue
            }
            if loads == 1, status["ready"] as? Bool == true, status["state"] as? Bool == true,
               status["composer"] as? Bool == true, status["bridge"] as? Bool == true,
               status["cleaned"] as? Bool == true, status["fits"] as? Bool == true,
               status["buttons"] as? Int ?? 0 > 0 {
                let check = try await view.evaluateJavaScript("""
                    (() => {
                        window.dispatchEvent(new Event("lumaSchedules"))
                        const schedules = document.querySelector("main").dataset.page === "schedules"
                        window.dispatchEvent(new Event("lumaHistory"))
                        const clips = document.querySelector("main").dataset.page === "clipboard"
                        document.querySelector('button[data-do="clip-settings"]').click()
                        const optIn = document.getElementById("automatic-media")
                        return schedules && clips && !!optIn && !optIn.checked && optIn.disabled
                    })()
                    """)
                guard check as? Bool == true else {throw StartupError("Dashboard menu and file capture preference check failed.")}
                print("Offscreen WebKit loaded state, native bridges, Schedules, Clipboard and the default-off media option. Private fragment cleared.")
                return
            }
        }
        preconditionFailure(title)
    }
}
