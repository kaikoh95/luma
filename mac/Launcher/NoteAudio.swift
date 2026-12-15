import AppKit
import UniformTypeIdentifiers
import WebKit

/// All permission decisions remain with WebKit and the person at this Mac.
/// The isolated script records trusted button clicks only. Page scripts can't
/// arm the check, call a native message handler or pass us any audio bytes.
@MainActor
final class NoteAudio: NSObject, WKDownloadDelegate, NSOpenSavePanelDelegate {
    static let page = LocalServer.origin.appendingPathComponent("notes")
    private static let prefix = page.absoluteString + "#note/"
    static let transcriptTypes = ["txt", "vtt", "srt", "json"]

    static func isEditor(_ url: URL?) -> Bool {
        guard let raw = url?.absoluteString, raw.hasPrefix(prefix) else { return false }
        let id = String(raw.dropFirst(prefix.count))
        return id == "new" || (id.count == 36 && UUID(uuidString: id) != nil)
    }

    static func isNotes(_ url: URL?) -> Bool { url == page || isEditor(url) }

    static func transcriptFile(_ url: URL) -> Bool {
        guard url.isFileURL, (url.host ?? "").isEmpty, !url.hasDirectoryPath,
              url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
              !url.path.utf8.contains(0), transcriptTypes.contains(url.pathExtension.lowercased()) else { return false }
        var file = stat()
        guard lstat(url.path, &file) == 0, file.st_mode & S_IFMT == S_IFREG,
              (1...2 * 1024 * 1024).contains(file.st_size),
              let values = try? url.resourceValues(forKeys: [.isAliasFileKey]) else { return false }
        return values.isAliasFile != true
    }

    static let gestures = """
        (() => {
            let start, save, active, pick, opened
            const base = '\(page.absoluteString)', prefix = base + '#note/'
            const editor = () => location.href.startsWith(prefix) &&
                /^(?:new|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$/.test(location.href.slice(prefix.length))
            const current = token => !!token?.node.deref()?.isConnected &&
                (location.href === token.href || (token.href === prefix + 'new' && editor()))
            document.addEventListener('click', event => {
                if (!event.isTrusted || document.hidden || (location.href !== base && !editor())) return
                const trigger = editor() && event.target.closest?.('main[data-page="notes"] .note-page .ns-import button.ns-pick:enabled')
                if (trigger && !trigger.hidden && !trigger.closest('[inert]')) {
                    const input = trigger.closest('.ns-import')?.querySelector('input[type=file]:enabled')
                    if (input && !input.multiple) pick = {node: new WeakRef(input), href: location.href, until: performance.now() + 5000}
                    return
                }
                const button = event.target.closest?.('button[data-nr]:enabled')
                const root = button?.closest('main[data-page="notes"] .note-recorder')
                if (!root || button.hidden) return
                if (button.dataset.nr === 'start' && root.dataset.state === 'setup' &&
                    root.querySelector('input[data-nr="consent"]:checked')) {
                    start = {node: new WeakRef(root), href: location.href, until: performance.now() + 120000}
                }
                if (button.dataset.nr === 'download' && root.dataset.state === 'ready') {
                    save = {node: new WeakRef(root), href: location.href, url: root.querySelector('audio')?.src, until: performance.now() + 5000}
                }
            }, true)
            globalThis.checkNoteAction = (action, url) => {
                if (action === 'clear' || (location.href !== base && !editor())) {
                    start = save = active = pick = opened = null
                    return false
                }
                if (action === 'pick') {
                    const intent = pick
                    pick = opened = null
                    if (document.hidden || !editor() || !current(intent) || performance.now() > intent.until) return false
                    opened = intent
                    return true
                }
                if (action === 'picked') {
                    const intent = opened
                    opened = null
                    return !document.hidden && editor() && current(intent)
                }
                if (action === 'active') return current(active) || current(start)
                if (action === 'save') {
                    const intent = save, root = intent?.node.deref()
                    save = null
                    return current(intent) && root.dataset.state === 'ready' &&
                        intent.url === url && performance.now() <= intent.until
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
        """
    private let world = WKContentWorld.world(name: "LumaNoteControls")
    private weak var web: WKWebView?
    weak var hub: Hub?
    private var route: NSKeyValueObservation?
    private var mic: NSKeyValueObservation?
    private var approvedBlob: URL?
    private var download: WKDownload?
    private var destination: NSSavePanel?
    private var suffix: String?
    private var generation = 0
    var onChange: (() -> Void)?
    private(set) var active = false {
        didSet { if oldValue != active { onChange?() } }
    }

    func install(in view: WKWebView, window: NSWindow) {
        web = view
        let script = WKUserScript(source: Self.gestures, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world)
        view.configuration.userContentController.addUserScript(script)
        route = view.observe(\.url, options: [.old, .new]) { [weak self] _, change in
            MainActor.assumeIsolated {
                guard let self, change.oldValue != change.newValue else { return }
                // A new note gets a permanent ID on first autosave. Only a
                // recorder still mounted in that editor can follow the change.
                if (change.oldValue ?? nil)?.absoluteString == Self.prefix + "new",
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

    private var foreground: Bool {
        guard let web, let window = web.window else { return false }
        return NSApp.isActive && window.isKeyWindow && window.isVisible && !window.isMiniaturized &&
            window.attachedSheet == nil && hub?.ready == true && Self.isNotes(web.url)
    }

    private func accepts(_ view: WKWebView, _ frame: WKFrameInfo) -> Bool {
        view === web && frame.webView === view && foreground && Self.local(frame.securityOrigin) &&
            Self.allowed(page: view.url, frame: frame.request.url, main: frame.isMainFrame)
    }

    private func take(_ action: String, url: URL? = nil) async -> Bool {
        guard let web, Self.isNotes(web.url) else { return false }
        let stamp = generation
        let result = try? await web.callAsyncJavaScript("return globalThis.checkNoteAction?.(action, url) === true",
            arguments: ["action": action, "url": url?.absoluteString ?? ""], contentWorld: world)
        return stamp == generation && result as? Bool == true
    }

    func transcriptGesture(_ view: WKWebView, frame: WKFrameInfo, selected: Bool) async -> Bool {
        guard !view.isLoading, Self.isEditor(view.url), accepts(view, frame),
              await take(selected ? "picked" : "pick") else { return false }
        return !view.isLoading && Self.isEditor(view.url) && accepts(view, frame)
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
        approvedBlob = nil
        destination?.cancel(nil)
        if let web {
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
              download == nil, accepts(view, action.sourceFrame), await take("save", url: url),
              download == nil, accepts(view, action.sourceFrame) else { return false }
        // WebKit delivers the transfer in a later callback. A switch to
        // another editor invalidates the original gesture in the meantime.
        approvedBlob = url
        return true
    }

    func beginDownload(_ view: WKWebView, action: WKNavigationAction, transfer: WKDownload) {
        guard download == nil, transfer.webView === view, Self.isLocalBlob(action.request.url),
              action.request.url == approvedBlob,
              action.request.url == transfer.originalRequest?.url, accepts(view, action.sourceFrame)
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

    func download(_ transfer: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard download === transfer else { completionHandler(nil); return }
        guard foreground, let window = web?.window, response.url == approvedBlob,
              response.url == transfer.originalRequest?.url, let ext = Self.audioExtension(response),
              let contentType = UTType(filenameExtension: ext)
        else { approvedBlob = nil; download = nil; completionHandler(nil); return }
        let panel = NSSavePanel()
        panel.title = "Save note recording"
        panel.message = "Choose a new name for this recording. Existing files will stay unchanged."
        panel.allowedContentTypes = [contentType]
        panel.allowsOtherFileTypes = false
        panel.nameFieldStringValue = "Luma audio " + Date.now.formatted(.iso8601).replacingOccurrences(of: ":", with: "-") + "." + ext
        panel.delegate = self
        suffix = ext
        destination = panel
        panel.beginSheetModal(for: window) { [weak self] result in
            defer { self?.destination = nil; self?.suffix = nil; self?.approvedBlob = nil }
            guard let self, self.download === transfer, result == .OK, self.hub?.ready == true,
                  self.approvedBlob == response.url, Self.isNotes(self.web?.url),
                  let url = panel.url, Self.newFile(url, ext: ext)
            else { self?.download = nil; completionHandler(nil); return }
            completionHandler(url)
        }
    }

    static func newFile(_ url: URL, ext: String) -> Bool {
        var info = stat()
        return url.isFileURL && url.pathExtension.lowercased() == ext &&
            lstat(url.path, &info) != 0 && errno == ENOENT
    }

    func panel(_ sender: Any, validate url: URL) throws {
        guard let suffix, Self.newFile(url, ext: suffix) else {
            throw StartupError("Choose a new filename with the suggested audio extension.")
        }
    }

    func download(_ transfer: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(.cancel)
    }

    func downloadDidFinish(_ transfer: WKDownload) {
        if transfer === download { download = nil }
    }

    func download(_ transfer: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard transfer === download else { return }
        download = nil
        approvedBlob = nil
        guard foreground, let window = web?.window else { return }
        let alert = NSAlert()
        alert.messageText = "Recording couldn’t be saved"
        alert.informativeText = "Keep this note open and try Download audio again."
        alert.beginSheetModal(for: window)
    }
}
