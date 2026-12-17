import SwiftUI
import WebKit

// Reopening the same link should work after navigating within the tab.
// Ordinary tab switches should leave the current workspace page untouched.
struct PortalLink: Equatable {
    let id = UUID()
    var page: LumaURL.WorkspacePage?
    var universeNode: String?
    var url: URL {
        if let universeNode { return LumaURL.WorkspacePage.universes.url.appending(path: universeNode) }
        return page?.url ?? PortalNavigation.home
    }
}

struct PortalView: View {
    let link: PortalLink
    @StateObject private var portal = PortalController()

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button { portal.back() } label: {
                    Image(systemName: "chevron.left").frame(width: 44, height: 44)
                }.accessibilityLabel("Back").disabled(!portal.canGoBack)
                Spacer(minLength: 0)
                Label(portal.host, systemImage: "lock")
                    .font(.caption.weight(.medium)).foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.8)
                Spacer(minLength: 0)
                Menu {
                    Button("Show workspace", systemImage: "square.grid.2x2") { portal.home() }
                    Button("Reload", systemImage: "arrow.clockwise") { portal.reload() }
                    Link("Open workspace in browser", destination: portal.entry)
                } label: {
                    Image(systemName: "ellipsis.circle").frame(width: 44, height: 44)
                }.accessibilityLabel("Workspace options")
            }.padding(.horizontal, 6)
            Divider()
            PortalSurface(controller: portal)
                .overlay {
                    if let message = portal.failure {
                        ContentUnavailableView {
                            Label("Workspace unavailable", systemImage: "wifi.exclamationmark")
                        } description: {
                            Text(message)
                        } actions: {
                            Button("Try again") { portal.retry() }.buttonStyle(.borderedProminent)
                            Link("Open workspace in browser", destination: portal.entry)
                        }.background(.background)
                    } else if portal.starting {
                        VStack(spacing: 14) {
                            Companion(size: 88, working: true)
                                .allowsHitTesting(false).accessibilityHidden(true)
                            Text("Waking Luma…").font(.headline)
                            ProgressView()
                        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(.background)
                    }
                }
        }
        .onChange(of: link, initial: true) { _, next in portal.follow(next) }
        .alert("Continue in your browser", isPresented: $portal.useBrowser) {
            Button("Open workspace") { UIApplication.shared.open(portal.entry) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("For sign-in methods that require your browser, sign in there and use the workspace in that tab. You can also return here and choose another method.")
        }
        .sheet(item: $portal.export) { file in
            ShareExport(url: file.url)
        }
    }
}

private struct PortalSurface: UIViewRepresentable {
    let controller: PortalController
    func makeUIView(context: Context) -> WKWebView { controller.web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

private struct ShareExport: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }
    func updateUIViewController(_ view: UIActivityViewController, context: Context) {}
}

private final class WorkspaceExport: Identifiable {
    static let root = FileManager.default.temporaryDirectory.appending(path: "LumaWorkspaceExports", directoryHint: .isDirectory)
    let id = UUID()
    let url: URL
    init(filename: String) throws {
        let folder = Self.root.appending(path: id.uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete])
        let name = (filename as NSString).lastPathComponent
        let safe = !name.isEmpty && !name.hasPrefix(".") && name.utf8.count <= 180 && !name.contains(/\p{C}/)
        url = folder.appendingPathComponent(safe ? name : "Workspace export")
    }
    deinit { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}

// Obtain only the deployment's public authentication origin. Never attach a
// native account, device token or browser cookie to this configuration lookup.
private final class PublicConfiguration: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func authHost() async -> String? {
        struct Configuration: Decodable {
            struct Project: Decodable { let url: URL }
            let supabase: Project?
        }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 6
        let session = URLSession(configuration: config, delegate: PublicConfiguration(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let address = URL(string: "/api/session", relativeTo: PortalNavigation.home)!.absoluteURL
        guard let (data, response) = try? await session.data(from: address),
              let http = response as? HTTPURLResponse, http.url == address, http.statusCode == 200,
              data.count <= 64_000, let result = try? JSONDecoder().decode(Configuration.self, from: data),
              let origin = result.supabase?.url, origin.scheme == "https", origin.user == nil,
              origin.password == nil, origin.port == nil else { return nil }
        return origin.host?.lowercased()
    }
}

@MainActor private final class PortalController: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let web: WKWebView
    @Published private(set) var starting = true
    @Published private(set) var canGoBack = false
    @Published private(set) var host = PortalNavigation.home.host!
    @Published private(set) var failure: String?
    @Published private(set) var entry = PortalNavigation.home
    private var lastLink: UUID?
    @Published var useBrowser = false
    @Published var export: WorkspaceExport?
    private var pending: [ObjectIdentifier: WorkspaceExport] = [:]
    private var authHost: String?
    private var history: NSKeyValueObservation?

    override init() {
        // Discard any interrupted download from the previous launch.
        try? FileManager.default.removeItem(at: WorkspaceExport.root)
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.websiteDataStore = .default()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        web.allowsBackForwardNavigationGestures = true
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.navigationDelegate = self
        web.uiDelegate = self
        history = web.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in
                guard let self else { return }
                self.canGoBack = self.web.canGoBack
            }
        }
    }

    func follow(_ link: PortalLink) {
        guard link.id != lastLink else { return }
        lastLink = link.id
        entry = link.url
        if web.url != entry || failure != nil { retry() }
    }
    func home() {
        entry = PortalNavigation.home
        retry()
    }
    func retry() {
        if failure != nil { failure = nil; starting = true }
        web.load(URLRequest(url: entry))
    }
    func back() { if web.canGoBack { web.goBack() } }
    func reload() {
        if PortalNavigation.destination(web.url) == .workspace { web.reload() }
        else { home() }
    }

    // Keep the first-party login flow in one web view for its PKCE state.
    // Untrusted links cannot open arbitrary apps or enter a native bridge.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        let source = action.sourceFrame.securityOrigin
        let fromWorkspace = source.protocol == "https" && source.host == PortalNavigation.home.host
        if action.shouldPerformDownload, fromWorkspace,
           url.absoluteString.hasPrefix("blob:https://luma.kaikoh.io/") { return .download }
        if action.targetFrame?.isMainFrame == false {
            return PortalNavigation.destination(url) == .workspace || url.absoluteString == "about:blank" ? .allow : .cancel
        }
        switch PortalNavigation.destination(url) {
        case .workspace, .account: break
        case .provider:
            if authHost == nil { authHost = await PublicConfiguration.authHost() }
            guard let authHost, url.host?.lowercased() == authHost else {
                useBrowser = true
                return .cancel
            }
        case .external:
            if url.host == "accounts.google.com" || !fromWorkspace {
                useBrowser = true
            } else if action.navigationType == .linkActivated && action.sourceFrame.isMainFrame {
                let alert = UIAlertController(title: "Open in browser?", message: url.host, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
                alert.addAction(UIAlertAction(title: "Open", style: .default) { _ in UIApplication.shared.open(url) })
                web.window?.rootViewController?.present(alert, animated: true)
            }
            return .cancel
        case .blocked: return .cancel
        }
        if action.shouldPerformDownload {
            return fromWorkspace && PortalNavigation.destination(url) == .workspace ? .download : .cancel
        }
        if action.targetFrame == nil {
            if action.request.httpMethod == "GET" { web.load(action.request) }
            return .cancel
        }
        return .allow
    }

    // Check the final URL as well as the original action on HTTP redirects.
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard let url = response.response.url else { return .cancel }
        let destination = PortalNavigation.destination(url)
        if !response.isForMainFrame {
            return destination == .workspace || url.absoluteString == "about:blank" ? .allow : .cancel
        }
        switch destination {
        case .workspace, .account: return .allow
        case .provider:
            if authHost == nil { authHost = await PublicConfiguration.authHost() }
            if let authHost, authHost == url.host?.lowercased() { return .allow }
        case .external, .blocked: break
        }
        useBrowser = true
        return .cancel
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        host = webView.url?.host ?? PortalNavigation.home.host!
        failure = nil
        starting = false
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let issue = error as NSError
        if issue.code == NSURLErrorCancelled || (issue.domain == "WebKitErrorDomain" && issue.code == 102) { return }
        starting = false
        failure = "Check your internet connection. Your iPhone pairing is unchanged."
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        failure = "Open your workspace again to reconnect."
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        guard frame.isMainFrame, frame.securityOrigin.protocol == "https",
              frame.securityOrigin.host == PortalNavigation.home.host,
              let root = webView.window?.rootViewController, root.presentedViewController == nil else {
            completionHandler(false)
            return
        }
        let alert = UIAlertController(title: "Luma", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "Continue", style: .default) { _ in completionHandler(true) })
        root.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        guard export == nil, pending.isEmpty, let url = response.url,
              url.absoluteString.hasPrefix("blob:https://luma.kaikoh.io/") || PortalNavigation.destination(url) == .workspace,
              let file = try? WorkspaceExport(filename: suggestedFilename) else { return nil }
        pending[ObjectIdentifier(download)] = file
        return file.url
    }
    func downloadDidFinish(_ download: WKDownload) {
        export = pending.removeValue(forKey: ObjectIdentifier(download))
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        pending[ObjectIdentifier(download)] = nil
    }
}
