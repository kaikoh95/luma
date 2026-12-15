import WebKit

@MainActor
enum Dashboard {
    static func webView(frame: NSRect, timers: TimerBridge, clipboard: ClipboardBridge,
                        store: WKWebsiteDataStore? = nil) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store ?? .default()
        configuration.userContentController.add(timers, name: "lumaTimer")
        configuration.userContentController.add(clipboard, name: "lumaClipboard")
        configuration.userContentController.addScriptMessageHandler(clipboard.media, contentWorld: .page, name: "lumaMedia")
        let view = WKWebView(frame: frame, configuration: configuration)
        view.underPageBackgroundColor = NSColor(srgbRed: 0.97, green: 0.97, blue: 0.96, alpha: 1)
        return view
    }
}
