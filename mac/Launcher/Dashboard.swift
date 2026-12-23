import WebKit

@MainActor
enum Dashboard {
    static func webView(frame: NSRect, timers: TimerBridge, clipboard: ClipboardBridge,
                        store: WKWebsiteDataStore? = nil, keys: DashboardKey? = nil) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store ?? .default()
        configuration.userContentController.add(timers, name: "lumaTimer")
        configuration.userContentController.add(clipboard, name: "lumaClipboard")
        configuration.userContentController.addScriptMessageHandler(clipboard.media, contentWorld: .page, name: "lumaMedia")
        if let keys { configuration.userContentController.addScriptMessageHandler(keys, contentWorld: .page, name: "lumaKey") }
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
