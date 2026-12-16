import AVFoundation
import Speech
import WebKit

// A call starts only on a trusted interaction in the local dashboard. Each
// utterance gets a fresh microphone tap. No samples are stored or sent over
// the bridge. The browser and this controller both reject stale turns.
@MainActor final class VoiceCall: NSObject, WKScriptMessageHandler {
    private static let world = WKContentWorld.world(name: "LumaVoiceActivation")
    static let gesture = DashboardGesture.script(button:"data-voice-start")
    struct Turn: Equatable {
        let call: String
        let number: Int
    }
    struct Message {
        let op: String
        let turn: Turn
        @MainActor init?(_ body: Any, frame: URL?, page: URL?, main: Bool) {
            guard main, DashboardNavigation.isDashboard(frame), DashboardNavigation.isDashboard(page),
                  !LocalServer.linked(frame), !LocalServer.linked(page),
                  let payload = body as? [String:Any], payload.count == 3,
                  let op = payload["op"] as? String, ["start","listen","pause","stop"].contains(op),
                  let call = payload["call"] as? String, UUID(uuidString:call) != nil,
                  let n = payload["turn"] as? Int, n > 0 else { return nil }
            self.op = op
            turn = Turn(call:call, number:n)
        }
    }

    private weak var view: WKWebView?
    private var call: String?
    var active: Bool { call != nil }
    private var approved = false
    private var last = 0
    private var current: Turn?
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?
    private var deadline: Task<Void,Never>?
    private var ending = false

    func install(in web: WKWebView, window: NSWindow) {
        self.view = web
        let controller = web.configuration.userContentController
        controller.addUserScript(WKUserScript(source: Self.gesture, injectionTime:.atDocumentStart,
                                              forMainFrameOnly:true, in:Self.world))
        controller.add(self, name:"lumaVoice")
        let center = NotificationCenter.default
        for name in [NSWindow.willCloseNotification, NSWindow.didMiniaturizeNotification] {
            center.addObserver(self, selector:#selector(hidden(_:)), name:name, object:window)
        }
        center.addObserver(self, selector:#selector(hidden(_:)), name:NSApplication.didHideNotification, object:NSApp)
    }

    private var visible: Bool {
        guard let view, let window = view.window else { return false }
        return window.isVisible && !window.isMiniaturized && !NSApp.isHidden &&
            DashboardNavigation.isDashboard(view.url) && !LocalServer.linked(view.url)
    }
    @objc private func hidden(_ notification: Notification) { hidden() }
    private func hidden() {
        if let call { emit("ended", Turn(call:call, number:last)) }
        stop()
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let web = view, web === message.webView, message.name == "lumaVoice",
              let input = Message(message.body, frame:message.frameInfo.request.url, page:web.url,
                                  main:message.frameInfo.isMainFrame) else { return }
        let turn = input.turn
        switch input.op {
        case "start":
            guard call == nil, visible, NSApp.isActive, web.window?.isKeyWindow == true else {
                emit("error",turn,code:"activation")
                return
            }
            call = turn.call
            last = turn.number
            current = turn
            Task { @MainActor [weak self, weak web] in
                let trusted = try? await web?.callAsyncJavaScript("return globalThis.takeActivation?.() === true",
                    arguments:[:], contentWorld:Self.world)
                guard let self, self.call == turn.call else { return }
                guard trusted as? Bool == true, self.visible else {
                    self.emit("error",turn,code:"activation")
                    self.stop()
                    return
                }
                self.approved = true
                await self.authorize(turn)
            }
        case "listen":
            guard call == turn.call, turn.number > last, current == nil, approved, visible else {
                emit("error",turn,code:"interrupted")
                return
            }
            current = turn
            last = turn.number
            Task { @MainActor [weak self] in await self?.authorize(turn) }
        case "pause":
            if current == turn { releaseInput() }
        case "stop":
            if call == turn.call { stop() }
        default: break
        }
    }

    private func authorize(_ turn: Turn) async {
        guard valid(turn) else { return }
        let access = await AVCaptureDevice.requestAccess(for:.audio)
        guard valid(turn) else { return }
        guard access else { return fail(turn,"microphone") }
        let status = await Self.speechPermission()
        guard valid(turn) else { return }
        guard status == .authorized else { return fail(turn,"speech") }
        guard let speech = SFSpeechRecognizer(), speech.isAvailable else { return fail(turn,"apple") }
        recognize(turn, with:speech)
    }
    nonisolated private static func speechPermission() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning:$0) }
        }
    }
    private func valid(_ turn: Turn) -> Bool {
        guard current == turn, approved else { return false }
        if !visible { hidden(); return false }
        return true
    }

    // AVAudioEngine delivers its tap on a real-time audio queue, never on
    // the main actor. Buffer appends are independent of the UI lifecycle.
    nonisolated private static func tap(_ node: AVAudioInputNode, _ input: SFSpeechAudioBufferRecognitionRequest) {
        node.installTap(onBus:0, bufferSize:1024, format:nil) { buffer,_ in input.append(buffer) }
    }
    private func recognize(_ turn: Turn, with speech: SFSpeechRecognizer) {
        guard AVCaptureDevice.default(for:.audio) != nil else { return fail(turn,"audio-capture") }
        speech.queue = .main
        let audio = AVAudioEngine()
        let node = audio.inputNode
        let format = node.outputFormat(forBus:0)
        guard format.channelCount > 0, format.sampleRate > 0 else { return fail(turn,"audio-capture") }
        let input = SFSpeechAudioBufferRecognitionRequest()
        input.shouldReportPartialResults = true
        input.taskHint = .dictation
        input.requiresOnDeviceRecognition = speech.supportsOnDeviceRecognition
        request = input
        recognizer = speech
        engine = audio
        Self.tap(node,input)
        task = speech.recognitionTask(with:input) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal == true
            let issue = error as NSError?
            Task { @MainActor in
                guard let self, self.valid(turn) else { return }
                if final {
                    self.finish(turn,text)
                } else if let issue {
                    if issue.domain == "kAFAssistantErrorDomain", issue.code == 1110 { self.finish(turn,nil) }
                    else { self.fail(turn,"apple") }
                } else if let text, !self.ending {
                    self.emit("draft",turn,text:text)
                    self.schedule(turn,after:1450,hasSpeech:true)
                }
            }
        }
        do { try audio.start() }
        catch { return fail(turn,"audio-capture") }
        emit("ready",turn)
        schedule(turn,after:17000,hasSpeech:false)
    }

    private func schedule(_ turn: Turn, after milliseconds:Int, hasSpeech:Bool) {
        deadline?.cancel()
        deadline = Task { @MainActor [weak self] in
            do { try await Task.sleep(for:.milliseconds(milliseconds)) } catch { return }
            guard let self, self.valid(turn) else { return }
            guard hasSpeech else { return self.finish(turn,nil) }
            self.ending = true
            self.stopEngine()
            self.request?.endAudio()
            // Wait for the recognizer's final result. Never promote a draft.
            do { try await Task.sleep(for:.seconds(6)) } catch { return }
            if self.valid(turn) { self.fail(turn,"timeout") }
        }
    }

    private func finish(_ turn:Turn, _ text:String?) {
        releaseInput()
        emit(text == nil ? "silence" : "final", turn, text:text ?? "")
    }
    private func fail(_ turn:Turn, _ code:String) {
        stop()
        emit("error",turn,code:code)
    }
    private func emit(_ type:String, _ turn:Turn, text:String = "", code:String = "") {
        guard let web = view, DashboardNavigation.isDashboard(web.url), !LocalServer.linked(web.url) else { return }
        let detail: [String:Any] = ["call":turn.call,"turn":turn.number,"type":type,"text":text,"code":code]
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('lumaVoice',{detail}))",
            arguments:["detail":detail], in:nil, in:.page, completionHandler:nil)
    }
    private func stopEngine() {
        engine?.stop()
        engine?.inputNode.removeTap(onBus:0)
        engine = nil
    }
    private func releaseInput() {
        current = nil
        deadline?.cancel()
        deadline = nil
        stopEngine()
        if !ending { request?.endAudio() }
        ending = false
        task?.cancel()
        task = nil
        request = nil
        recognizer = nil
    }
    func stop() {
        call = nil
        approved = false
        last = 0
        releaseInput()
    }
}
