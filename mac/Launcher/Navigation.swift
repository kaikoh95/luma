import WebKit

/// AppKit may deliver a URL before either the window or the local hub exists.
/// Retain only the latest screen, never the inbound URL or any of its contents.
@MainActor
final class DashboardNavigation {
    enum Screen: String, CaseIterable {
        case home, chats, pool, goals, clipboard, schedules, workflows, activity, notes, advanced, usage, settings, install, tailscale, pair, join

        init?(url: URL) {
            // Match the canonical spelling before decoding. No credentials, ports,
            // encoded characters, parameters, fragments or pairing links.
            let prefix = "luma://open/"
            let raw = url.absoluteString
            guard raw.hasPrefix(prefix) else { return nil }
            let name = String(raw.dropFirst(prefix.count))
            // Older desktop and browser invitations used a separate Accounts page.
            let aliases = [
                "accounts": "pool", "settings/accounts": "pool", "settings/machine-pool": "pool",
                "settings/pool": "pool", "settings/machines": "pool", "history": "activity",
                "settings/history": "activity", "settings/activity": "activity"
            ]
            self.init(rawValue: aliases[name] ?? name)
        }
    }

    // The web sidebar uses the button position for its guarded click handler.
    struct SidebarShortcut {
        let page: Screen
        let detail: String
        var key: String { detail }
        var modifiers: NSEvent.ModifierFlags { .command }
        var title: String { page.rawValue.capitalized }
    }

    static let sidebar: [SidebarShortcut] = {
        let pages: [Screen] = [.chats, .notes, .goals, .schedules, .workflows, .clipboard,
                               .advanced, .usage]
        return pages.enumerated().map { index, page in
            SidebarShortcut(page: page, detail: page == .usage ? "0" : String(index + 1))
        }
    }()

    enum Destination {
        case screen(Screen)
        case review, history, schedules, agentSetup, conductor

        var arguments: [String: String] {
            switch self {
            case .screen(let screen): return ["kind": "screen", "routeName": screen.rawValue]
            case .review: return ["kind": "menu", "routeName": "lumaReview"]
            case .history: return ["kind": "menu", "routeName": "lumaHistory"]
            case .schedules: return ["kind": "menu", "routeName": "lumaSchedules"]
            case .conductor: return ["kind": "menu", "routeName": "lumaConductor"]
            case .agentSetup: return ["kind": "menu", "routeName": "lumaAgentSetup"]
            }
        }
    }

    static func isDashboard(_ url: URL?) -> Bool {
        guard LocalServer.owns(url), let path = url?.path else { return false }
        if LocalServer.linked(url) { return true }
        if path == "/" || path == "/setup" || path == "/setup/tailscale" { return true }
        return Screen.allCases.contains { $0 != .install && path == "/" + $0.rawValue }
    }

    private weak var dashboard: WKWebView?
    private var pending: Destination?
    private var delivery: Task<Void, Never>?

    func request(_ destination: Destination) {
        pending = destination
        deliver()
    }

    func detach() {
        delivery?.cancel()
        dashboard = nil
    }

    func attach(_ view: WKWebView) {
        dashboard = view
        deliver()
    }

    private func deliver() {
        delivery?.cancel()
        guard let dashboard, let pending else { return }
        delivery = Task { [weak self, weak dashboard] in
            // didFinish can precede completion of the dashboard's initial fetch.
            // Check and invoke in one turn to avoid racing module initialization.
            var delay: UInt64 = 50_000_000
            while !Task.isCancelled, let dashboard, Self.isDashboard(dashboard.url) {
                do {
                    let result = try await dashboard.callAsyncJavaScript("""
                        if (kind === 'menu') {
                            if ((routeName === 'lumaAgentSetup' || routeName === 'lumaReview' || routeName === 'lumaConductor') && typeof window.lumaNavigate !== 'function') return false
                            if (routeName === 'lumaConductor' &&
                                (document.getElementById('luma-agent')?.hidden || document.querySelector('dialog[open]'))) return false
                            window.dispatchEvent(new CustomEvent(routeName))
                        } else {
                            if (typeof window.lumaNavigate !== 'function') return false
                            window.lumaNavigate(routeName)
                        }
                        return true
                        """, arguments: pending.arguments, contentWorld: .page)
                    guard !Task.isCancelled else { return }
                    if result as? Bool == true {
                        self?.pending = nil
                        return
                    }
                    try await Task.sleep(nanoseconds: delay)
                    delay = min(delay * 2, 1_000_000_000)
                } catch {
                    // A reload will attach a fresh dashboard and retry the pending screen.
                    return
                }
            }
        }
    }
}

/// This bridge can reveal the guide. Only its native buttons request access.
@MainActor
final class PermissionEntry: NSObject, WKScriptMessageHandler {
    private let show: (Bool) -> Void
    init(show: @escaping (Bool) -> Void) { self.show = show }

    static func accepts(_ body: Any, frame: URL?, page: URL?, main: Bool) -> Bool {
        main && (body as? String == "open" || body as? String == "fullControl") &&
            DashboardNavigation.isDashboard(frame) && !LocalServer.linked(frame) &&
            DashboardNavigation.isDashboard(page) && !LocalServer.linked(page)
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaPermissions", let web = message.webView,
              web.window?.isKeyWindow == true, NSApp.isActive,
              Self.accepts(message.body, frame: message.frameInfo.request.url,
                           page: web.url, main: message.frameInfo.isMainFrame) else { return }
        show(message.body as? String == "fullControl")
    }
}

@MainActor
enum ChatFilePicker {
    static func allows(frame: URL?, page: URL?, main: Bool) -> Bool {
        main && DashboardNavigation.isDashboard(frame) && DashboardNavigation.isDashboard(page)
            && !LocalServer.linked(frame) && !LocalServer.linked(page)
    }

    static func isDocument(_ url: URL) -> Bool {
        guard url.isFileURL, ["txt", "md", "csv", "json"].contains(url.pathExtension.lowercased()),
              let file = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .isAliasFileKey])
        else { return false }
        return file.isRegularFile == true && file.isSymbolicLink != true && file.isAliasFile != true
    }
}

/// The isolated picker can only fill the local dashboard's path field.
/// Granting access is a separate, explicit action in Agent settings.
@MainActor
final class ProjectFolderPicker: NSObject, WKScriptMessageHandlerWithReply {
    static let world = WKContentWorld.world(name: "LumaProjectFolder")
    private let choose: (WKWebView, WKFrameInfo) async -> String?
    init(in view: WKWebView, choose: @escaping (WKWebView, WKFrameInfo) async -> String?) {
        self.choose = choose
        super.init()
        let controller = view.configuration.userContentController
        controller.addScriptMessageHandler(self, contentWorld: Self.world, name: "lumaProjectFolder")
        controller.addUserScript(WKUserScript(source: Self.gesture, injectionTime: .atDocumentEnd,
                                               forMainFrameOnly: true, in: Self.world))
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let view = message.webView, message.body as? String == "choose",
              ChatFilePicker.allows(frame: message.frameInfo.request.url, page: view.url,
                                    main: message.frameInfo.isMainFrame)
        else { replyHandler(nil, "Open Agent settings on this Mac."); return }
        Task { @MainActor in
            replyHandler(await choose(view, message.frameInfo) ?? "", nil)
        }
    }
    static func isLocalFolder(_ url: URL) -> Bool {
        guard url.isFileURL, (url.host ?? "").isEmpty, !url.path.contains(where: { $0.isNewline }),
              let info = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey, .isAliasFileKey, .volumeIsLocalKey])
        else { return false }
        return info.isDirectory == true && info.isSymbolicLink != true && info.isAliasFile != true && info.volumeIsLocal == true
    }
    static let gesture = """
        (() => {
            if (location.origin + '/' !== '\(LocalServer.origin.absoluteString)' || location.pathname.startsWith('/linked')) return
            document.documentElement.setAttribute('data-luma-folder-picker', '')
            const area = 'dialog#dialog[open] #agent-config #agent-projects[open] '
            const field = () => document.querySelector(area + 'input#project-path:enabled')
            document.addEventListener('click', async event => {
                if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || document.hidden || !document.hasFocus()) return
                const button = event.target.closest?.(area + 'button#project-browse:enabled')
                if (!button?.getClientRects().length || button.closest('[inert]')) return
                const input = field()
                if (input?.parentElement !== button.parentElement) return
                try {
                    const path = await webkit.messageHandlers.lumaProjectFolder.postMessage('choose')
                    if (!path || input !== field() || !button.isConnected || button.closest('[inert]') || document.hidden) return
                    input.value = path
                    input.dispatchEvent(new Event('input', {bubbles:true}))
                } catch {
                    if (input === field()) input.focus({preventScroll:true})
                }
            }, true)
        })()
        """
}

/// Preview is a separate, local-only chooser. Never widen the set of files
/// that a chat import or a Notes transcript can receive.
@MainActor
enum WorkPreviewPicker {
    static let world = WKContentWorld.world(name: "LumaWorkPreview")
    private static let text = ["txt", "log", "css", "html", "xml", "ts", "js", "jsx", "tsx", "py",
                               "sh", "sql", "yaml", "yml", "toml", "md", "markdown", "csv", "json"]
    private static let documents = ["pdf", "png", "jpg", "jpeg", "gif", "webp"]
    private static let media = ["mp3", "m4a", "wav", "ogg", "oga", "flac", "webm", "mp4", "mov", "ogv"]
    static let extensions = text + documents + media

    static func isDocument(_ url: URL) -> Bool {
        let ext = url.pathExtension.lowercased()
        guard url.isFileURL, (url.host ?? "").isEmpty, !url.hasDirectoryPath, extensions.contains(ext),
              url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
              !url.path.utf8.contains(0) else { return false }
        let limit: off_t = text.contains(ext) ? 512 * 1024 : (media.contains(ext) ? 512 : 32) * 1024 * 1024
        var file = stat()
        guard lstat(url.path, &file) == 0, file.st_mode & S_IFMT == S_IFREG, file.st_nlink == 1,
              (1...limit).contains(file.st_size),
              let values = try? url.resourceValues(forKeys: [.isAliasFileKey, .volumeIsLocalKey])
        else { return false }
        return values.isAliasFile != true && values.volumeIsLocal == true
    }

    // WKOpenPanelParameters doesn't identify the input. In an isolated world,
    // bind a trusted button click to its ensuing file.click() and recheck that
    // same input on return, even if the page replaced the chat while choosing.
    static let gesture = """
        (() => {
            let intent, requested, opened
            const area = 'main:is([data-page="home"],[data-page="chat"]) #work-preview:not([hidden]) .wp-stage > '
            const input = () => document.querySelector(area + 'input#work-preview-file[type=file]:enabled')
            document.addEventListener('click', event => {
                const node = event.target
                if (node.matches?.('input[type=file]')) {
                    requested = node.id === 'work-preview-file'
                    if (!requested || node !== intent?.node || node.dataset.choosing !== 'true') intent = null
                    return
                }
                if (!event.isTrusted) return
                intent = requested = null
                if (event.defaultPrevented || event.button !== 0 || document.hidden || !document.hasFocus()) return
                const button = node.closest?.(area + 'button#work-preview-choose:enabled')
                if (!button?.getClientRects().length || button.closest('[inert]')) return
                const file = input()
                if (file?.parentElement === button.parentElement)
                    intent = {node: file, until: performance.now() + 3000}
            }, true)
            globalThis.takeWorkPreview = selected => {
                const file = input(), token = selected ? opened : intent, clicked = requested
                intent = requested = opened = null
                if (!selected && !clicked && !token && file?.dataset.choosing !== 'true') return 'chat'
                if (!file || token?.node !== file || file.multiple || file.webkitdirectory || document.hidden ||
                    file.dataset.choosing !== 'true' || location.href !== '\(LocalServer.origin.absoluteString)') return 'deny'
                if (!selected) {
                    if (!clicked || performance.now() > token.until) return 'deny'
                    opened = token
                }
                return 'preview'
            }
        })()
        """
}


// Install this in a separate WKContentWorld per feature. Only a user click
// on the corresponding control grants a short-lived, single-use intent.
enum DashboardGesture {
    static func script(button attribute: String) -> String {
        """
        (() => {
          let until=0
          document.addEventListener('click',event=>{
            until=0
            if(!event.isTrusted || event.button!==0 || event.defaultPrevented ||
               document.hidden || !document.hasFocus()) return
            const button=event.target.closest?.('button[\(attribute)]:enabled')
            if(button?.getClientRects().length && !button.closest('[inert]'))
              until=performance.now()+3000
          },true)
          globalThis.takeActivation=()=>{
            const valid=until>performance.now() && !document.hidden
            until=0
            return valid
          }
        })()
        """
    }
}
