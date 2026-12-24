import WebKit

@MainActor
enum Dashboard {
    static func webView(frame: NSRect, timers: TimerBridge, clipboard: ClipboardBridge,
                        store: WKWebsiteDataStore? = nil, keys: DashboardKey? = nil,
                        presses: PressMessage? = nil) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store ?? .default()
        configuration.userContentController.add(timers, name: "lumaTimer")
        configuration.userContentController.add(clipboard, name: "lumaClipboard")
        configuration.userContentController.addScriptMessageHandler(clipboard.media, contentWorld: .page, name: "lumaMedia")
        if let keys { configuration.userContentController.addScriptMessageHandler(keys, contentWorld: .page, name: "lumaKey") }
        if let presses { configuration.userContentController.addScriptMessageHandler(presses, contentWorld: .page, name: "lumaPress") }
        let view = WKWebView(frame: frame, configuration: configuration)
        view.underPageBackgroundColor = NSColor(srgbRed: 0.97, green: 0.97, blue: 0.96, alpha: 1)
        return view
    }
}

/// Answers the page's lumaKey with the key of the hub that runs now.
@MainActor final class DashboardKey: NSObject, WKScriptMessageHandlerWithReply {
    weak var hub: Hub?
    private let dashboard: (URL?) -> Bool
    init(dashboard: @escaping (URL?) -> Bool) { self.dashboard = dashboard }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) async -> (Any?, String?) {
        let frame = message.frameInfo
        guard let key = hub?.dashboardKey(mainFrame: frame.isMainFrame, url: frame.request.url, dashboard: dashboard)
        else { return (nil, "Refused.") }
        return (key, nil)
    }
}

/// Answers the page's lumaPress. The page names a card and never an address.
@MainActor final class PressMessage: NSObject, WKScriptMessageHandlerWithReply {
    var open: (String) async -> String = { _ in "unavailable" }
    var card: (String) async throws -> PressCard = { _ in throw StartupError("Hub unavailable.") }
    var browse: (URL) -> Bool = { NSWorkspace.shared.open($0) }
    private let dashboard: (URL?) -> Bool
    init(dashboard: @escaping (URL?) -> Bool) { self.dashboard = dashboard }

    /// The whole rule of the message. {press:ID} opens the prompt, {approve:ID} opens the approval
    /// page that the hub gives for that ID. Everything else is unavailable and opens nothing.
    static func reply(mainFrame: Bool, url: URL?, dashboard: (URL?) -> Bool, body: Any,
                      open: (String) async -> String, card: (String) async throws -> PressCard,
                      browse: (URL) -> Bool) async -> [String: String] {
        let refused = ["outcome": "unavailable"]
        guard mainFrame, LocalServer.owns(url), dashboard(url),
              let body = body as? [String: Any], body.count == 1,
              let (verb, value) = body.first, let id = value as? String,
              id.range(of: "^(hand|press)_[A-Za-z0-9_-]{8,64}$", options: .regularExpression)
                == id.startIndex..<id.endIndex else { return refused }
        if verb == "press" { return ["outcome": await open(id)] }
        guard verb == "approve", let found = try? await card(id), found.handoff == id,
              let text = found.approve, let address = URLComponents(string: text),
              address.scheme == "https", address.host?.isEmpty == false, address.path == "/approve",
              address.fragment?.isEmpty == false, let link = address.url, browse(link) else { return refused }
        return ["outcome": "sent"]
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) async -> (Any?, String?) {
        let frame = message.frameInfo
        let answer = await Self.reply(mainFrame: frame.isMainFrame, url: frame.request.url, dashboard: dashboard,
                                      body: message.body, open: open, card: card, browse: browse)
        return (answer, nil)
    }
}
