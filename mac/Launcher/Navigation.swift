import WebKit

/// AppKit may deliver a URL before either the window or the local hub exists.
/// Retain only the latest screen, never the inbound URL or any of its contents.
@MainActor
final class DashboardNavigation {
    enum Screen: String, CaseIterable {
        case home, overview, chats, browsers, desktops, beams, pool, goals, clipboard, schedules, workflows, activity, notes, universes, advanced, usage, settings, account, install, tailscale, pair, join

        init?(url: URL) {
            // Match the canonical spelling before decoding. No credentials, ports,
            // encoded characters, parameters, fragments or pairing links.
            let prefix = "luma://open/"
            let raw = url.absoluteString
            guard raw.hasPrefix(prefix) else { return nil }
            let name = String(raw.dropFirst(prefix.count))
            // Older desktop and browser invitations used a separate Accounts page.
            let aliases = [
                "remotes": "browsers", "remotes/browsers": "browsers", "remotes/desktops": "desktops", "remotes/beams": "beams",
                "constellation": "pool", "settings/constellation": "pool",
                "accounts": "pool", "settings/accounts": "pool", "settings/machine-pool": "pool",
                "settings/pool": "pool", "settings/machines": "pool", "history": "activity",
                "settings/account": "account", "settings/history": "activity", "settings/activity": "activity"
            ]
            self.init(rawValue: aliases[name] ?? name)
        }
    }

    // Number the main destinations in sidebar order, just as the web dashboard does.
    struct SidebarShortcut {
        let page: Screen
        // What the page is told to open: the key, or the page's name where there is none.
        let detail: String
        var key: String { detail == page.rawValue ? "" : detail }
        var modifiers: NSEvent.ModifierFlags { .command }
        // Constellation's letter works without a second item in the menu.
        var hidden: Bool { detail == "C" }
        var title: String {
            switch page {
            case .overview: return "Workspace Home"
            case .browsers: return "Remotes"
            case .pool: return "Constellation"
            default: return page.rawValue.capitalized
            }
        }
    }

    static let sidebar = [Screen.chats, .browsers, .notes, .goals, .schedules, .workflows, .clipboard]
        .enumerated().map { index, page in SidebarShortcut(page: page, detail: String(index + 1)) }
        + [SidebarShortcut(page: .advanced, detail: Screen.advanced.rawValue),
           SidebarShortcut(page: .universes, detail: "8"),
           SidebarShortcut(page: .pool, detail: "9"),
           SidebarShortcut(page: .pool, detail: "C"),
           SidebarShortcut(page: .usage, detail: Screen.usage.rawValue),
           // Uppercase H adds Shift and leaves Command-H available for Hide.
           SidebarShortcut(page: .overview, detail: "H")]

    // Keep Command-L local to the active Luma window, including Float.
    // Other apps use it for their address bar or their own commands.
    static func panelMenuItem(target: AnyObject, action: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: "Show Luma Panel", action: action, keyEquivalent: "l")
        item.keyEquivalentModifierMask = .command
        item.target = target
        return item
    }

    static func recordingMenuItem(target: AnyObject, action: Selector) -> NSMenuItem {
        // AppKit uses the shifted character for letters. Lowercase r would intercept Reload.
        let item = NSMenuItem(title: "Record Meeting or Screen…", action: action, keyEquivalent: "R")
        item.target = target
        item.image = NSImage(systemSymbolName: "record.circle", accessibilityDescription: nil)
        item.setAccessibilityLabel(item.title)
        return item
    }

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

    static func noteID(_ url: URL?) -> String? {
        let base = LocalServer.origin.appendingPathComponent("notes").absoluteString
        guard let raw = url?.absoluteString,
              let prefix = [base + "/", base + "#note/"].first(where: { raw.hasPrefix($0) }) else { return nil }
        let id = String(raw.dropFirst(prefix.count))
        return id == "new" || (id.count == 36 && UUID(uuidString: id) != nil) ? id : nil
    }

    static func isUniverse(_ url: URL?) -> Bool {
        let base = LocalServer.origin.appendingPathComponent("universes").absoluteString
        guard let raw = url?.absoluteString else { return false }
        if raw == base { return true }
        guard raw.hasPrefix(base + "/") else { return false }
        let id = String(raw.dropFirst(base.count + 1))
        return id == "system" || id == "intelligence" ||
            (id.count == 36 && UUID(uuidString: id)?.uuidString.lowercased() == id)
    }

    static func isDashboard(_ url: URL?) -> Bool {
        guard LocalServer.owns(url), let path = url?.path else { return false }
        if LocalServer.linked(url) { return true }
        if path == "/" || path == "/setup" || path == "/setup/tailscale" { return true }
        if path == "/remotes" || path == "/remotes/browsers" || path == "/remotes/desktops" || path == "/remotes/beams" { return true }
        if path.hasPrefix("/notes/") { return noteID(url) != nil }
        if path.hasPrefix("/universes") { return isUniverse(url) }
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

// Sign-in, approved releases, Help and reviewed handoffs use the default
// browser. The local installer link stays in the app.
enum DashboardLink {
    static let guide = URL(string: "https://github.com/kaikoh95/luma/blob/main/docs/self-hosting.md")!
    static let support = URL(string: "https://buymeacoffee.com/kaikoh")!
    static let methods = ["passkey", "password", "google"].map { "https://kaikoh.io/account#" + $0 }
    static let install = LocalServer.origin.appendingPathComponent("install")
    private static let latest = "https://github.com/kaikoh95/luma/releases/latest"
    static let releases = [latest, "https://github.com/kaikoh95/luma/tree/main/ios", "https://github.com/kaikoh95/luma/tree/main/android"] + [
        "Luma-macOS-arm64.dmg", "Luma-Windows-x64.zip", "Luma-Linux-x64.tar.gz", "Luma-Linux-arm64.tar.gz"
    ].map { latest + "/download/" + $0 }

    static func accepts(_ url: URL) -> Bool {
        let raw = url.absoluteString
        if methods.contains(raw) { return true }
        if let part = url.fragment, raw.hasPrefix("https://luma.kaikoh.io/workspace#") {
            if part.hasPrefix("device=") {
                return part.range(of: #"^device=[a-f0-9]{64}$"#, options: .regularExpression) != nil
            }
            guard part.hasPrefix("pair="), raw.utf8.count <= 768,
                  let invitation = String(part.dropFirst(5)).removingPercentEncoding,
                  let info = URLComponents(string: invitation), info.scheme == "luma", info.host == "pair",
                  info.user == nil, info.password == nil, info.port == nil, info.path.isEmpty, info.fragment == nil,
                  let items = info.queryItems, items.count == 3 else { return false }
            return items.contains { $0.name == "url" && $0.value == "https://luma.kaikoh.io" } &&
                items.contains { $0.name == "pin" && $0.value?.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil } &&
                items.contains { $0.name == "code" && $0.value?.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil }
        }
        guard raw.utf8.count <= 495, url.scheme == "https", url.port == nil, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, let host = url.host, host.utf8.count <= 253,
              raw.hasPrefix("https://\(host)/"),
              host.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#, options: .regularExpression) != nil,
              host.range(of: #"(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$"#, options: .regularExpression) == nil,
              let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath,
              !path.contains("//") else { return false }
        return path.split(separator: "/").allSatisfy { component in
            guard let text = component.removingPercentEncoding?.precomposedStringWithCompatibilityMapping else { return false }
            return text != "." && text != ".." && text.range(of: #"[^\p{L}\p{N}\p{M}._~()! '-]"#, options: .regularExpression) == nil
        }
    }

    // A linkActivated navigation alone can also be produced by a script.
    // Record a single short-lived, trusted click in an isolated content world.
    static let gesture = """
        (() => {
            let pending
            const releases = new Set(['\(releases.joined(separator: "', '"))'])
            const methods = new Set(['\(methods.joined(separator: "', '"))'])
            const install = '\(install.absoluteString)'
            const valid = link => {
                if (!link?.isConnected || document.hidden || !document.hasFocus() || !link.getClientRects().length ||
                    link.hasAttribute('download')) return false
                if (link.href === install)
                    return ['/install', install].includes(link.getAttribute('href')) && ['', '_self', '_blank'].includes(link.target)
                if (link.target !== '_blank' || link.rel !== 'noopener noreferrer') return false
                if (link.matches('#install-page a[data-release][href], dialog#dialog[open] #modal .modal-body a#link-release[href]'))
                    return link.getAttribute('href') === link.href && releases.has(link.href)
                if (link.matches('main[data-page="chat"] #agent-handoff #handoff-site > a#handoff-open-site[href]')) return true
                if (link.matches('dialog#dialog[open] #modal .modal-body a#workspace-signin[href]'))
                    return link.href.split('#')[0] === 'https://luma.kaikoh.io/workspace' && (!link.hash || /^#(device=|pair=)/.test(link.hash))
                if (link.matches('.universe-page a[data-universe-portal][href]'))
                    return link.href === 'https://luma.kaikoh.io/workspace/universes'
                if (link.matches('#workspace-account #passport-settings li[data-method] > a[href]'))
                    return methods.has(link.href) && link.getAttribute('href') === link.href &&
                        link.hash === '#' + link.parentElement.dataset.method
                if (link.matches('#app > aside #account-panel > a#account-support[href]'))
                    return link.href === '\(support.absoluteString)'
                if (!link.matches('dialog#dialog[open] #modal .modal-body > footer.settings-help > a[href]')) return false
                return (link.id === 'self-hosting-guide' && link.href === '\(guide.absoluteString)') ||
                    (link.id === 'support-luma' && link.href === '\(support.absoluteString)')
            }
            document.addEventListener('click', event => {
                pending = null
                if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return
                const link = event.target.closest?.('a[href]')
                if (!valid(link)) return
                const click = pending = {node: new WeakRef(link), href: link.href, until: performance.now() + 2500}
                setTimeout(() => { if (pending === click) pending = null }, 2500)
            })
            globalThis.takeDashboardLink = url => {
                const click = pending, link = click?.node.deref()
                pending = null
                return valid(link) && click.href === url && link.href === url && performance.now() <= click.until
            }
        })()
        """
}

/// This bridge can reveal the guide. Only its native buttons request access.
@MainActor
final class PermissionEntry: NSObject, WKScriptMessageHandler {
    private let show: (Bool, String?) -> Void
    private let mark: (String, Bool) -> Void
    init(mark: @escaping (String, Bool) -> Void = { _, _ in }, show: @escaping (Bool, String?) -> Void) {
        self.show = show
        self.mark = mark
    }

    /// The tick beside a code that the page shows: "controlInvite:<code id>", with ":off" when cleared.
    static func code(_ body: Any) -> (id: String, control: Bool)? {
        guard let text = body as? String, text.hasPrefix("controlInvite:") else { return nil }
        var id = String(text.dropFirst("controlInvite:".count))
        let off = id.hasSuffix(":off")
        if off { id.removeLast(4) }
        return UUID(uuidString: id) == nil ? nil : (id, !off)
    }

    static func accepts(_ body: Any, frame: URL?, page: URL?, main: Bool) -> Bool {
        main && (body as? String == "open" || body as? String == "fullControl" || code(body) != nil) &&
            DashboardNavigation.isDashboard(frame) && !LocalServer.linked(frame) &&
            DashboardNavigation.isDashboard(page) && !LocalServer.linked(page)
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaPermissions", let web = message.webView,
              web.window?.isKeyWindow == true, NSApp.isActive,
              Self.accepts(message.body, frame: message.frameInfo.request.url,
                           page: web.url, main: message.frameInfo.isMainFrame) else { return }
        if let code = Self.code(message.body) { return mark(code.id, code.control) }
        show(message.body as? String == "fullControl", nil)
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
