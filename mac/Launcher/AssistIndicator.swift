import AppKit
import WebKit

/// Mirrors a locally approved session. Only a human pressing Stop Sharing can
/// send a request from this bridge. It has no start or approval API.
@MainActor
final class AssistIndicator: NSObject, WKScriptMessageHandler {
    weak var hub: Hub?
    private(set) var revision = 0
    private weak var dashboard: WKWebView?
    private var stopTask: Task<Void, Never>?
    private var panel: NSPanel?
    private let menuItem = NSMenuItem(title: "Stop Sharing", action: nil, keyEquivalent: "")
    var active: Bool { !menuItem.isHidden }
    var onStart: (() -> Void)?

    func install(in web: WKWebView, menu: NSMenu) {
        dashboard = web
        web.configuration.userContentController.add(self, name: "lumaAssist")
        menuItem.target = self
        menuItem.action = #selector(stop)
        menuItem.isHidden = true
        menuItem.image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(paletteColors: [.systemRed]))
        menuItem.attributedTitle = NSAttributedString(string: "Stop Sharing", attributes: [.foregroundColor: NSColor.systemRed])
        menu.insertItem(menuItem, at: 0)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lumaAssist", message.frameInfo.isMainFrame, hub?.ready == true,
              let view = message.webView, view === dashboard,
              DashboardNavigation.isDashboard(view.url), !LocalServer.linked(view.url),
              LocalServer.owns(message.frameInfo.request.url), !LocalServer.linked(message.frameInfo.request.url),
              let body = message.body as? [String: Bool], let active = body["active"] else { return }
        revision += 1
        update(active)
    }

    func update(_ active: Bool) {
        if active { show() }
        else if !menuItem.isHidden { clear() }
    }

    private func show() {
        guard panel == nil else { return }
        if !active { onStart?() }
        menuItem.isHidden = false
        guard let area = NSScreen.screens.first?.visibleFrame else { return }
        let frame = NSRect(x: area.maxX - 181, y: area.maxY - 56, width: 161, height: 38)
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.canHide = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.title = "Luma screen sharing"
        let button = NSButton(title: "Stop Sharing", target: self, action: #selector(stop))
        button.isBordered = false
        button.wantsLayer = true
        button.layer?.backgroundColor = NSColor(srgbRed: 0.76, green: 0.10, blue: 0.17, alpha: 1).cgColor
        button.layer?.cornerRadius = 19
        button.image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: nil)
        button.imagePosition = .imageLeading
        button.contentTintColor = .white
        button.attributedTitle = NSAttributedString(string: " Stop Sharing", attributes: [
            .foregroundColor: NSColor.white, .font: NSFont.systemFont(ofSize: 14, weight: .semibold)
        ])
        button.setAccessibilityLabel("Stop sharing this Mac’s screen and controls")
        button.toolTip = "End the Luma assistance session now"
        button.frame = NSRect(origin: .zero, size: frame.size)
        panel.contentView = button
        panel.orderFrontRegardless()
        self.panel = panel
    }

    func clear() {
        revision += 1
        stopTask?.cancel()
        stopTask = nil
        menuItem.isHidden = true
        panel?.orderOut(nil)
        panel = nil
    }

    @objc private func stop() {
        guard !menuItem.isHidden, stopTask == nil, let hub, hub.ready else { return }
        if let dashboard, DashboardNavigation.isDashboard(dashboard.url), !LocalServer.linked(dashboard.url) {
            dashboard.evaluateJavaScript("window.dispatchEvent(new Event('lumaStopAssist'))")
        }
        // Keep the native control available during navigation and while WebKit
        // is suspended. The UI's active:false acknowledgement cancels this task.
        stopTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(nanoseconds: 350_000_000)
                guard hub.ready else { self?.clear(); return }
                var request = hub.localRequest("assist")
                request.httpMethod = "POST"
                request.timeoutInterval = 4
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = Data(#"{"op":"stop"}"#.utf8)
                let config = URLSessionConfiguration.ephemeral
                config.connectionProxyDictionary = [:]
                let client = URLSession(configuration: config)
                defer { client.invalidateAndCancel() }
                let (_, response) = try await client.data(for: request)
                guard !Task.isCancelled else { return }
                guard let http = response as? HTTPURLResponse, LocalServer.owns(http.url),
                      (200...299).contains(http.statusCode) else { throw URLError(.badServerResponse) }
                self?.clear()
            } catch {
                guard !Task.isCancelled, let self else { return }
                self.stopTask = nil
                let alert = NSAlert()
                alert.messageText = "Luma couldn’t confirm that sharing stopped"
                alert.informativeText = "Quit Luma to close all connections, or try stopping again."
                alert.addButton(withTitle: "Quit Luma")
                alert.addButton(withTitle: "Try Again")
                if alert.runModal() == .alertFirstButtonReturn { NSApp.terminate(nil) }
                else { self.stop() }
            }
        }
    }
}
