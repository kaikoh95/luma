import AppKit
import UniformTypeIdentifiers
import WebKit

// Match the temporary download link to a trusted click on the same visible
// group of local export controls before presenting the native save panel.
enum UniverseFiles {
    static let gestures = """
        (() => {
            let pending, picked, opened
            const upload = '.universe-modal[open] input[data-universe-upload][type=file]:enabled'
            const visible = field => field?.isConnected && field.matches(upload) && !field.multiple &&
                !field.webkitdirectory && field.getClientRects().length > 0 && !field.closest('[inert],[hidden]') && !document.hidden
            const valid = link => link?.isConnected &&
                link.matches('.universe-modal[open] a[data-universe-original][download]') &&
                link.href.startsWith('blob:' + location.origin + '/') &&
                link.getClientRects().length > 0 && !link.closest('[inert],[hidden]') && !document.hidden && document.hasFocus()
            document.addEventListener('click', event => {
                pending = picked = null
                if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return
                const field = event.target.closest?.(upload)
                if (visible(field) && document.hasFocus())
                    picked = {field:new WeakRef(field),page:location.href,until:performance.now()+2500}
                const link = event.target.closest?.('a[download]')
                if (valid(link)) pending = {link:new WeakRef(link),url:link.href,name:link.download,
                    page:location.href,until:performance.now()+2500}
            }, true)
            globalThis.takeUniversePick = selected => {
                const intent = selected ? opened : picked
                picked = opened = null
                if (!visible(intent?.field.deref()) || intent.page !== location.href) return false
                if (!selected) {
                    if (performance.now() > intent.until) return false
                    opened = intent
                }
                return true
            }
            globalThis.takeUniverseDownload = url => {
                const intent = pending
                pending = null
                const link = intent?.link.deref()
                return valid(link) && intent.url === url && link.href === url && link.download === intent.name &&
                    location.href === intent.page && performance.now() <= intent.until ? {universe:intent.name} : false
            }
        })()
        """
}

enum DiagramExport {
    static let gestures = """
        (() => {
            let pending
            const selector = '.diagram-exports > button:is([data-diagram-export="png"],[data-diagram-export="json"]):enabled'
            const visible = button => button?.isConnected && button.matches(selector) &&
                button.getClientRects().length && !button.closest('[inert],[hidden]') &&
                !document.hidden && document.hasFocus()
            const current = intent => {
                const button = intent?.button.deref()
                return visible(button) && button.parentElement === intent.group.deref() &&
                    button.dataset.diagramExport === intent.format && location.href === intent.href &&
                    performance.now() <= intent.until
            }
            document.addEventListener('click', event => {
                if (event.isTrusted) {
                    pending = null
                    const button = event.target.closest?.(selector)
                    if (event.button !== 0 || event.defaultPrevented || !visible(button)) return
                    pending = {button:new WeakRef(button), group:new WeakRef(button.parentElement),
                        format:button.dataset.diagramExport, href:location.href, until:performance.now()+5000}
                    return
                }
                const link = event.target
                if (!pending || pending.url || !link.matches?.('a[download]')) return
                if (!current(pending) || link.parentElement !== pending.group.deref() ||
                    !link.href.startsWith('blob:' + location.origin + '/') || link.target ||
                    !['luma-diagram.', 'luma-workflow.'].some(prefix => link.download === prefix + pending.format)) {
                    pending = null
                    return
                }
                pending.name = link.download
                pending.url = link.href
            }, true)
            globalThis.takeDiagramExport = url => {
                const intent = pending
                pending = null
                return url && intent?.url === url && current(intent) ? {diagram:intent.name} : false
            }
        })()
        """

    static func type(_ name: String) -> UTType? {
        switch name {
        case "luma-diagram.png", "luma-workflow.png": return .png
        case "luma-diagram.json", "luma-workflow.json": return .json
        default: return nil
        }
    }

    @MainActor static func accepts(_ response: URLResponse, name: String) -> Bool {
        guard NoteAudio.isLocalBlob(response.url), let type = type(name),
              let mime = response.mimeType?.lowercased().split(separator: ";").first,
              mime == (type == .png ? "image/png" : "application/json") else { return false }
        let maximum: Int64 = type == .png ? 32 * 1024 * 1024 : 1024 * 1024
        return (1...maximum).contains(response.expectedContentLength)
    }
}

/// All permission decisions remain with WebKit and the person at this Mac.
/// The isolated script records trusted user actions only. Page scripts can't
/// arm the check, call a native message handler or pass us any audio bytes.
@MainActor
final class NoteAudio: NSObject, WKDownloadDelegate, WKScriptMessageHandler, NSOpenSavePanelDelegate {
    static let page = LocalServer.origin.appendingPathComponent("notes")
    enum FileKind: String { case transcript, text, attachment }
    static let transcriptTypes = ["txt", "vtt", "srt", "json"]
    static let textTypes = ["txt", "md", "markdown", "csv"]

    static func isEditor(_ url: URL?) -> Bool { DashboardNavigation.noteID(url) != nil }

    static func isNotes(_ url: URL?) -> Bool { url == page || isEditor(url) }

    static func transcriptFile(_ url: URL) -> Bool {
        regularFile(url, types: transcriptTypes, maximum: 2 * 1024 * 1024) != nil
    }

    private static func regularFile(_ url: URL, types: [String]? = nil, minimum: off_t = 1, maximum: off_t) -> stat? {
        guard url.isFileURL, (url.host ?? "").isEmpty, !url.hasDirectoryPath,
              url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
              !url.path.utf8.contains(0), types?.contains(url.pathExtension.lowercased()) != false else { return nil }
        var file = stat()
        guard lstat(url.path, &file) == 0, file.st_mode & S_IFMT == S_IFREG,
              (minimum...maximum).contains(file.st_size),
              let values = try? url.resourceValues(forKeys: [.isAliasFileKey]), values.isAliasFile != true
        else { return nil }
        return file
    }

    static func universeFile(_ url: URL) -> Bool {
        guard let file = regularFile(url, minimum: 0, maximum: 25 * 1024 * 1024),
              file.st_nlink == 1, attachmentName(url.lastPathComponent)
        else { return false }
        return true
    }

    static func attachmentFiles(_ urls: [URL]) -> Bool {
        (1...10).contains(urls.count) && urls.allSatisfy { url in
            guard let file = regularFile(url, maximum: 32 * 1024 * 1024),
                  file.st_nlink == 1, url.lastPathComponent.precomposedStringWithCanonicalMapping.utf8.count <= 240
            else { return false }
            return true
        }
    }

    static func textFile(_ url: URL) -> Bool {
        guard let file = regularFile(url, types: textTypes, maximum: 20_000), file.st_nlink == 1,
              (try? url.resourceValues(forKeys: [.volumeIsLocalKey]))?.volumeIsLocal == true else { return false }
        let descriptor = open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
        guard descriptor >= 0 else { return false }
        defer { Darwin.close(descriptor) }
        var actual = stat()
        guard fstat(descriptor, &actual) == 0, actual.st_dev == file.st_dev, actual.st_ino == file.st_ino,
              actual.st_size == file.st_size, actual.st_mode & S_IFMT == S_IFREG else { return false }
        var bytes = [UInt8](repeating: 0, count: Int(actual.st_size) + 1)
        let count = bytes.withUnsafeMutableBytes { Darwin.read(descriptor, $0.baseAddress, $0.count) }
        guard count == actual.st_size, let text = String(bytes: bytes.prefix(count), encoding: .utf8)
        else { return false }
        let visible = text.drop(while: { $0 == "\u{FEFF}" || $0.isWhitespace })
        return !visible.isEmpty && !text.unicodeScalars.contains {
            ($0.value < 32 && ![9, 10, 13].contains($0.value)) || (127...159).contains($0.value)
        }
    }

    static let gestures = """
        (() => {
            let start, save, active, armed, pick, opened, attachment
            const base = '\(page.absoluteString)', prefixes = [base + '/', base + '#note/']
            const editor = () => prefixes.some(prefix => location.href.startsWith(prefix) &&
                /^(?:new|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$/.test(location.href.slice(prefix.length)))
            const current = token => !!token?.node.deref()?.isConnected &&
                (location.href === token.href || (prefixes.some(prefix => token.href === prefix + 'new') && editor()))
            const body = 'main[data-page="notes"] .note-page .note-editor .ne-body'
            const commandOption = '[role="option"]:is([data-command="file"],[data-command="screen"],[data-command="attach"])'
            const setup = globalThis.webkit?.messageHandlers?.lumaMeetingSetup
            document.addEventListener('DOMContentLoaded', () => {
                document.documentElement.dataset.lumaRecording = 'available'
                if (setup) document.documentElement.dataset.lumaMeeting = 'available'
            }, {once:true})
            const menu = '.ne-commands[role="listbox"]'
            const textPicker = 'input.ne-file[type=file]:enabled'
            const attachmentPicker = 'input.ne-attach[type=file]:enabled'
            const attachmentLink = 'a[data-note-file][download]'
            const fileSelector = () => (editor() ? body + ' .ne-files ' : 'main[data-page="notes"] .nl-preview[open] ') + attachmentLink
            const pickerValid = token => {
                const node = token?.node.deref()
                const selector = token?.kind === 'transcript' ? '.ns-import input[type=file]:enabled' :
                    body + ' > ' + (token?.kind === 'attachment' ? attachmentPicker : textPicker)
                return !document.hidden && editor() && current(token) && node.multiple === (token.kind === 'attachment') &&
                    !node.webkitdirectory && node.parentElement === token.parent.deref() && !node.closest('[inert]') &&
                    node.matches(selector)
            }
            // WKOpenPanelParameters has no input identifier. Only accept the
            // same input clicked synchronously by this editor's handler.
            function arm(input, kind) {
                if (!input?.parentElement) return
                const intent = {kind, node: new WeakRef(input), parent: new WeakRef(input.parentElement),
                    href: location.href, until: performance.now() + 5000}
                armed = intent
                setTimeout(() => { if (armed === intent) armed = null }, 0)
            }
            function insert(option) {
                if (!option?.getClientRects().length || option.closest('[hidden],[inert]') ||
                    !option.matches(body + ' > ' + menu + ' > ' + commandOption)) return
                if (option.dataset?.command === 'screen') {
                    const recorder = option.closest('.ne-body')?.querySelector('.note-recorder')
                    if (['idle','unavailable'].includes(recorder?.dataset.state)) setup?.postMessage(lumaTakeMessage())
                    return
                }
                const attach = option.dataset?.command === 'attach'
                arm(option.closest('.ne-body')?.querySelector(':scope > ' + (attach ? attachmentPicker : textPicker)),
                    attach ? 'attachment' : 'text')
            }
            document.addEventListener('keydown', event => {
                if (!event.isTrusted) return
                armed = pick = null
                const field = event.target
                if (event.key !== 'Enter' || event.keyCode === 229 || event.repeat || event.isComposing ||
                    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented ||
                    document.hidden || !document.hasFocus() || !editor() || field !== document.activeElement ||
                    !field.matches?.(body + ' > :is(.ne-rich[contenteditable], textarea.ne-draft:enabled)')) return
                const list = field.parentElement.querySelector(':scope > ' + menu)
                const option = list?.querySelector(commandOption + '[aria-selected="true"]')
                if (option?.id && list.id && field.getAttribute('aria-controls') === list.id &&
                    field.getAttribute('aria-activedescendant') === option.id) insert(option)
            }, true)
            document.addEventListener('click', event => {
                if (event.isTrusted && !document.hidden && document.hasFocus() && event.button === 0 &&
                    !event.defaultPrevented && (editor() || location.href === base)) {
                    attachment = null
                    const link = event.target.closest?.(fileSelector())
                    if (link?.getClientRects().length && !link.closest('[hidden],[inert]') &&
                        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(link.dataset.noteFile)) {
                        attachment = {node:new WeakRef(link), href:location.href, url:link.href, name:link.download,
                            id:link.dataset.noteFile, until:performance.now()+5000}
                        return
                    }
                    const attach = editor() && event.target.closest?.(body + ' button[data-ne-attach]:enabled')
                    if (attach && attach.getClientRects().length && !attach.closest('[hidden],[inert]')) {
                        arm(attach.closest('.ne-body').querySelector(':scope > ' + attachmentPicker), 'attachment')
                        return
                    }
                }
                // The link disappears before WebKit delivers its delegate
                // callback. Keep its original name for the matching receipt.
                if (save && event.target.matches?.('a[download]')) {
                    const link = event.target, root = save.node.deref()
                    if (root && root === link.parentElement && root.dataset.state === 'ready' &&
                        link.href === root.querySelector('audio')?.src && link.download.length <= 80) {
                        save.name = link.download
                        save.link = link.href
                    }
                    return
                }
                if (event.target.matches?.('input[type=file]')) {
                    pick = event.target === armed?.node.deref() && pickerValid(armed) ? armed : null
                    armed = null
                    return
                }
                if (!event.isTrusted || document.hidden || (location.href !== base && !editor())) return
                armed = pick = null
                const option = event.target.closest?.(commandOption)
                if (option && editor() && event.button === 0 && !event.defaultPrevented && document.hasFocus()) {
                    insert(option)
                    return
                }
                const trigger = editor() && event.target.closest?.('main[data-page="notes"] .note-page .ns-import button.ns-pick:enabled')
                if (trigger && !trigger.hidden && !trigger.closest('[inert]')) {
                    const input = trigger.closest('.ns-import')?.querySelector('input[type=file]:enabled')
                    arm(input, 'transcript')
                    return
                }
                const button = event.target.closest?.('button[data-nr]:enabled')
                const root = button?.closest('main[data-page="notes"] .note-recorder')
                if (!root || button.hidden) return
                if (button.dataset.nr === 'start' && root.dataset.state === 'setup' &&
                    root.querySelector('input[data-nr="consent"]:checked')) {
                    save = active = null
                    start = {node: new WeakRef(root), href: location.href, until: performance.now() + 120000}
                }
                if (button.dataset.nr === 'stop' && ['recording','paused'].includes(root.dataset.state) &&
                    current(active) && active.node.deref() === root) {
                    // The final chunk arrives after the trusted Stop. Only the
                    // audio preview mounted by this recorder can consume it.
                    save = {node: new WeakRef(root), href: location.href, stopped: true, until: performance.now() + 10000}
                }
                if (button.dataset.nr === 'confirm') save = null
                if (button.dataset.nr === 'download' && root.dataset.state === 'ready') {
                    save = {node: new WeakRef(root), href: location.href, url: root.querySelector('audio')?.src, until: performance.now() + 5000}
                }
            }, true)
            globalThis.checkNoteAction = (action, url) => {
                if (action === 'clear' || (location.href !== base && !editor())) {
                    start = save = active = armed = pick = opened = attachment = null
                    return false
                }
                if (action === 'pick') {
                    const intent = pick
                    pick = opened = null
                    if (!pickerValid(intent) || performance.now() > intent.until) return false
                    opened = intent
                    return intent.kind
                }
                if (action === 'picked') {
                    const intent = opened
                    opened = null
                    return pickerValid(intent) && intent.kind
                }
                if (action === 'active') return current(active) || current(start)
                if (action === 'save' && attachment?.url === url) {
                    const intent = attachment, link = intent.node.deref()
                    attachment = null
                    return current(intent) && link.matches(fileSelector()) && link.href === url &&
                        link.download === intent.name && link.dataset.noteFile === intent.id &&
                        performance.now() <= intent.until && {attachment:intent.name} || false
                }
                if (action === 'save') {
                    const intent = save, root = intent?.node.deref()
                    save = null
                    return current(intent) && root.dataset.state === 'ready' && root.querySelector('audio')?.src === url &&
                        (intent.stopped || intent.url === url) && performance.now() <= intent.until &&
                        intent.link === url && intent.name || false
                }
                const root = start?.node.deref()
                if (!current(start) || performance.now() > start.until) return false
                const state = root.dataset.state
                if (action === 'prompt' && !start.prompted && state === 'asking') {
                    start.prompted = true
                    return true
                }
                if (action === 'capture' && ['asking','recording','paused'].includes(state)) {
                    active = start
                    start = null
                    return true
                }
                return false
            }
        })()
        // Contract 5.12, WHICH NOTE: the take that the page names for this press, or the word of today without one.
        function lumaTakeMessage(node) {
          let raw = null
          try {
            if (node === undefined) node = document.querySelector('.note-recorder')
            raw = node ? node.getAttribute('data-take') : null
          } catch (error) {}
          if (typeof raw !== 'string') return 'setup'
          try {
            const take = JSON.parse(raw)
            return {note: take.note, block: take.block, anchor: take.anchor}
          } catch (error) { return null }
        }
        """
    private let world = WKContentWorld.world(name: "LumaNoteControls")
    private weak var web: WKWebView?
    weak var hub: Hub?
    private var route: NSKeyValueObservation?
    private var mic: NSKeyValueObservation?
    private var approvedBlob: URL?
    private var download: WKDownload?
    private var destination: RecordingDestination?
    private var downloadName = ""
    private enum DownloadKind { case audio, attachment, diagram, universe }
    private var downloadKind = DownloadKind.audio
    private var savePanel: NSSavePanel?
    private var downloadBytes: Int64?
    private var generation = 0
    private var editorGeneration = 0
    var onChange: (() -> Void)?
    var openMeeting: (() -> Void)?

    // Only opens native setup. The source picker, consent and Start
    // controls stay in the native window and are never exposed to the page.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let view = message.webView
        let accepted = message.name == "lumaMeetingSetup" && !active && view?.isLoading == false &&
            Self.isEditor(view?.url) && view.map { accepts($0, message.frameInfo) } == true
        let asked = Self.setup(message.body, accepted: accepted)
        guard asked.open else { return }
        NoteTake.shared.target = asked.target
        openMeeting?()
    }

    /// What a message of the gesture script asks for: nothing, the setup of today, or the setup with the note and
    /// the block of the take (Contract 5.12, WHICH NOTE). A frame that is not the editor gets nothing.
    static func setup(_ body: Any, accepted: Bool) -> (open: Bool, target: NoteTake.Target?) {
        let target = NoteTake.Target(message: body)
        guard accepted, body as? String == "setup" || target != nil else { return (false, nil) }
        return (true, target)
    }

    private(set) var active = false {
        didSet { if oldValue != active { onChange?() } }
    }

    func install(in view: WKWebView, window: NSWindow) {
        web = view
        if #available(macOS 15, *), openMeeting != nil {
            view.configuration.userContentController.add(self, contentWorld: world, name: "lumaMeetingSetup")
        }
        let script = WKUserScript(source: Self.gestures, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world)
        view.configuration.userContentController.addUserScript(script)
        view.configuration.userContentController.addUserScript(WKUserScript(source: UniverseFiles.gestures,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
        view.configuration.userContentController.addUserScript(WKUserScript(source: DiagramExport.gestures,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
        route = view.observe(\.url, options: [.old, .new]) { [weak self] _, change in
            MainActor.assumeIsolated {
                guard let self, change.oldValue != change.newValue else { return }
                // The hub serves Notes again: a take that did not reach its note goes on.
                if Self.isNotes(change.newValue ?? nil), self.hub?.ready == true { NoteTake.shared.resume() }
                // A new note gets a permanent ID on first autosave. Only a
                // recorder still mounted in that editor can follow the change.
                if DashboardNavigation.noteID(change.oldValue ?? nil) == "new",
                   Self.isEditor(change.newValue ?? nil) {
                    guard self.active else { return }
                    let stamp = self.generation
                    Task { @MainActor in
                        let valid = await self.take("active")
                        if !valid && stamp == self.generation { self.stop() }
                    }
                } else { self.stop() }
            }
        }
        mic = view.observe(\.microphoneCaptureState) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.captureChanged() }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(windowClosed),
                                               name: NSWindow.willCloseNotification, object: window)
    }

    @objc private func windowClosed(_ note: Notification) { stop() }

    static func local(scheme: String, host: String, port: Int) -> Bool {
        let base = LocalServer.origin
        return scheme == base.scheme && host == base.host && port == base.port
    }

    private static func local(_ origin: WKSecurityOrigin) -> Bool {
        local(scheme: origin.protocol, host: origin.host, port: origin.port)
    }

    static func allowed(page: URL?, frame: URL?, main: Bool) -> Bool {
        // The main frame request can still refer to the original owner
        // document after the dashboard uses history.pushState to open Notes.
        main && isNotes(page) && DashboardNavigation.isDashboard(frame) && !LocalServer.linked(frame)
    }

    private var dashboardActive: Bool {
        guard let web, let window = web.window else { return false }
        return NSApp.isActive && window.isKeyWindow && window.isVisible && !window.isMiniaturized &&
            window.attachedSheet == nil && hub?.ready == true
    }

    private func accepts(_ view: WKWebView, _ frame: WKFrameInfo, diagram: Bool = false) -> Bool {
        guard view === web, frame.webView === view, dashboardActive, Self.local(frame.securityOrigin) else { return false }
        if diagram {
            return !view.isLoading && ChatFilePicker.allows(frame: frame.request.url, page: view.url, main: frame.isMainFrame)
        }
        return Self.allowed(page: view.url, frame: frame.request.url, main: frame.isMainFrame)
    }

    private func take(_ action: String) async -> Bool {
        guard let web, Self.isNotes(web.url) else { return false }
        let stamp = generation
        let result = try? await web.callAsyncJavaScript("return globalThis.checkNoteAction?.(action) === true",
            arguments: ["action": action], contentWorld: world)
        return stamp == generation && result as? Bool == true
    }

    func universeGesture(_ view: WKWebView, frame: WKFrameInfo, selected: Bool) async -> Bool {
        guard DashboardNavigation.isUniverse(view.url), accepts(view, frame, diagram: true) else { return false }
        let stamp = editorGeneration
        let answer = try? await view.callAsyncJavaScript("return globalThis.takeUniversePick?.(selected) === true",
            arguments: ["selected": selected], contentWorld: world)
        return stamp == editorGeneration && answer as? Bool == true && DashboardNavigation.isUniverse(view.url) &&
            accepts(view, frame, diagram: true)
    }

    func fileGesture(_ view: WKWebView, frame: WKFrameInfo, selected: Bool) async -> FileKind? {
        guard !view.isLoading, Self.isEditor(view.url), accepts(view, frame) else { return nil }
        let stamp = generation
        let value = try? await view.callAsyncJavaScript("return globalThis.checkNoteAction?.(action)",
            arguments: ["action": selected ? "picked" : "pick"], contentWorld: world)
        guard stamp == generation, !view.isLoading, Self.isEditor(view.url), accepts(view, frame),
              let kind = value as? String else { return nil }
        return FileKind(rawValue: kind)
    }

    func permission(_ view: WKWebView, origin: WKSecurityOrigin, frame: WKFrameInfo,
                    type: WKMediaCaptureType) async -> WKPermissionDecision {
        await Self.decision(type, eligible: {
            !view.isLoading && Self.local(origin) && accepts(view, frame)
        }, gesture: { await take("prompt") })
    }

    static func decision(_ type: WKMediaCaptureType, eligible: () -> Bool,
                         gesture: () async -> Bool) async -> WKPermissionDecision {
        guard type == .microphone, eligible(), await gesture(), eligible() else { return .deny }
        return .prompt
    }

    // WebKit may remember an earlier decision. Verify the fresh user gesture
    // again at capture start, without stopping a recording on an app switch.
    private func captureChanged() {
        guard let web, web.microphoneCaptureState != .none else {
            generation += 1
            active = false
            return
        }
        guard !active else { return }
        active = true
        let stamp = generation
        Task { @MainActor [weak self] in
            guard let self, stamp == self.generation else { return }
            let allowed = await self.take("capture")
            guard stamp == self.generation else { return }
            if !allowed || self.hub?.ready != true || !Self.isNotes(web.url) { self.stop() }
        }
    }

    func stop() {
        generation += 1
        editorGeneration += 1
        approvedBlob = nil
        savePanel?.cancel(nil)
        if let web {
            web.evaluateJavaScript("globalThis.takeDiagramExport?.('')", in: nil, in: world, completionHandler: nil)
            if Self.isNotes(web.url) {
                web.evaluateJavaScript("globalThis.checkNoteAction?.('clear')", in: nil, in: world, completionHandler: nil)
            }
            if web.microphoneCaptureState != .none { web.setMicrophoneCaptureState(.none, completionHandler: nil) }
        }
        active = false
    }

    static func isLocalBlob(_ url: URL?) -> Bool {
        let prefix = "blob:" + LocalServer.origin.absoluteString
        guard let raw = url?.absoluteString, raw.hasPrefix(prefix) else { return false }
        return UUID(uuidString: String(raw.dropFirst(prefix.count))) != nil
    }

    func allowDownload(_ view: WKWebView, action: WKNavigationAction) async -> Bool {
        guard let url = action.request.url, action.shouldPerformDownload, Self.isLocalBlob(url),
              download == nil, accepts(view, action.sourceFrame, diagram: true) else { return false }
        // A microphone transitioning to .none during this await is expected
        // on Stop. Switching editors still invalidates this response.
        let stamp = editorGeneration
        let result = try? await view.callAsyncJavaScript("""
            return globalThis.takeUniverseDownload?.(url) || globalThis.takeDiagramExport?.(url) || globalThis.checkNoteAction?.('save', url)
            """,
            arguments: ["url": url.absoluteString], contentWorld: world)
        let info = result as? [String: String]
        let diagram = info?["diagram"], file = info?["attachment"], universe = info?["universe"]
        guard stamp == editorGeneration, let name = universe ?? diagram ?? file ?? (result as? String),
              download == nil, accepts(view, action.sourceFrame, diagram: diagram != nil || universe != nil) else { return false }
        if universe != nil {
            guard DashboardNavigation.isUniverse(view.url), Self.attachmentName(name) else { return false }
            downloadKind = .universe
        } else if diagram != nil {
            guard DiagramExport.type(name) != nil else { return false }
            downloadKind = .diagram
        } else {
            guard file == nil ? RecordingDestination.validName(name) : Self.attachmentName(name) else { return false }
            downloadKind = file == nil ? .audio : .attachment
        }
        // WebKit delivers the transfer in a later callback. A switch to
        // another editor invalidates the original gesture in the meantime.
        approvedBlob = url
        downloadName = name
        return true
    }

    func beginDownload(_ view: WKWebView, action: WKNavigationAction, transfer: WKDownload) {
        guard download == nil, transfer.webView === view, Self.isLocalBlob(action.request.url),
              action.request.url == approvedBlob,
              action.request.url == transfer.originalRequest?.url,
              accepts(view, action.sourceFrame, diagram: downloadKind == .diagram ||
                downloadKind == .universe && DashboardNavigation.isUniverse(view.url))
        else { transfer.cancel(nil); return }
        download = transfer
        transfer.delegate = self
    }

    static func audioExtension(_ response: URLResponse) -> String? {
        guard isLocalBlob(response.url), (1...64 * 1024 * 1024).contains(response.expectedContentLength),
              let mime = response.mimeType?.lowercased().split(separator: ";").first else { return nil }
        switch mime {
        case "audio/mp4", "audio/x-m4a": return "m4a"
        case "video/mp4": return "mp4"
        case "audio/webm", "video/webm": return "webm"
        case "audio/ogg": return "ogg"
        case "audio/mpeg": return "mp3"
        case "audio/aac": return "aac"
        case "audio/wav", "audio/x-wav": return "wav"
        case "audio/flac": return "flac"
        default: return nil
        }
    }

    static func attachmentName(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.count <= 240 && !name.hasPrefix(".") && !name.hasSuffix(".") &&
            name == name.trimmingCharacters(in: .whitespacesAndNewlines) &&
            name.rangeOfCharacter(from: .controlCharacters.union(.newlines)
                .union(CharacterSet(charactersIn: "/\\:"))) == nil
    }

    static func attachmentResponse(_ response: URLResponse) -> Bool {
        isLocalBlob(response.url) && response.mimeType?.lowercased() == "application/octet-stream" &&
            (1...32 * 1024 * 1024).contains(response.expectedContentLength)
    }

    // WKDownload requires a fresh destination. Never remove an existing file,
    // follow a selected link, or automatically open an attachment.
    static func freshDestination(_ url: URL) -> Bool {
        guard url.isFileURL, (url.host ?? "").isEmpty, !url.hasDirectoryPath,
              attachmentName(url.lastPathComponent), !url.path.utf8.contains(0) else { return false }
        var existing = stat()
        return lstat(url.path, &existing) != 0 && errno == ENOENT
    }

    func panel(_ sender: Any, validate url: URL) throws {
        guard Self.freshDestination(url) else {
            throw NSError(domain: "Luma", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Choose a new file name."
            ])
        }
    }

    private func saveFile(_ transfer: WKDownload, response: URLResponse, completion: @escaping (URL?) -> Void) {
        let diagram = downloadKind == .diagram, universe = downloadKind == .universe
        let original = DashboardNavigation.isUniverse(web?.url) && Self.isLocalBlob(response.url) &&
            response.mimeType?.lowercased() == "application/octet-stream" &&
            (0...25 * 1024 * 1024).contains(response.expectedContentLength)
        guard dashboardActive, let window = web?.window, response.url == approvedBlob,
              response.url == transfer.originalRequest?.url,
              diagram ? DiagramExport.accepts(response, name: downloadName) :
                universe ? original : Self.isNotes(web?.url) && Self.attachmentResponse(response) else {
            completed(nil)
            completion(nil)
            return
        }
        let panel = NSSavePanel(), stamp = editorGeneration
        if diagram, let type = DiagramExport.type(downloadName) {
            panel.title = "Export Diagram"
            panel.message = "Save a copy of this diagram as a new file."
            panel.allowedContentTypes = [type]
            panel.allowsOtherFileTypes = false
        } else {
            panel.title = universe ? "Save Universe Original" : "Save Attachment"
            panel.message = "Save a new local copy."
        }
        panel.nameFieldStringValue = downloadName
        panel.isExtensionHidden = false
        panel.delegate = self
        savePanel = panel
        panel.beginSheetModal(for: window) { [weak self, weak window] answer in
            guard let self, self.savePanel === panel, self.download === transfer else { completion(nil); return }
            self.savePanel = nil
            guard answer == .OK, let url = panel.url, let window, self.web?.window === window,
                  self.editorGeneration == stamp, self.approvedBlob == response.url, self.hub?.ready == true,
                  Self.freshDestination(url),
                  !diagram || url.pathExtension.lowercased() == DiagramExport.type(self.downloadName)?.preferredFilenameExtension else {
                self.completed(nil)
                completion(nil)
                return
            }
            completion(url)
        }
    }

    func download(_ transfer: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard download === transfer else { completionHandler(nil); return }
        if downloadKind != .audio {
            saveFile(transfer, response: response, completion: completionHandler)
            return
        }
        guard dashboardActive, Self.isNotes(web?.url), response.url == approvedBlob,
              response.url == transfer.originalRequest?.url, let ext = Self.audioExtension(response),
              let pending = try? RecordingDestination(stem: Self.audioStem(downloadName, suffix: ext), suffix: ext)
        else {
            completed(nil)
            completionHandler(nil)
            return
        }
        destination = pending
        downloadBytes = response.expectedContentLength
        completionHandler(pending.writerURL)
    }

    static func audioStem(_ suggested: String, suffix: String) -> String {
        let fallback = RecordingDestination.datedName("Luma Audio")
        guard suggested.utf8.count <= 80, suggested.hasSuffix("." + suffix) else { return fallback }
        let stem = String(suggested.dropLast(suffix.count + 1))
        guard RecordingDestination.validName(stem),
              stem.range(of: #"^Luma-audio-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}(?:-[a-f0-9]{12})?$"#,
                         options: .regularExpression) != nil else {
            return fallback
        }
        return stem
    }

    func download(_ transfer: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(.cancel)
    }

    func downloadDidFinish(_ transfer: WKDownload) {
        guard transfer === download else { return }
        completed(try? destination?.finish(expectedBytes: downloadBytes))
    }

    func download(_ transfer: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard transfer === download else { return }
        completed(nil)
    }

    private func completed(_ saved: URL?) {
        let name = downloadName
        let notify = approvedBlob != nil && downloadKind == .audio
        downloadKind = .audio
        savePanel = nil
        download = nil
        destination = nil
        downloadBytes = nil
        downloadName = ""
        approvedBlob = nil
        guard notify, let web, Self.isNotes(web.url), hub?.ready == true else { return }
        // Return just the name to this editor. No native paths or file data.
        web.callAsyncJavaScript("""
            window.dispatchEvent(new CustomEvent('lumaRecordingSaved', { detail:{ name, savedName, ok } }))
            """, arguments: ["name": name, "savedName": saved?.lastPathComponent ?? "", "ok": saved != nil],
            in: nil, in: .page, completionHandler: nil)
    }
}
