import AppKit
import SwiftUI
import UniformTypeIdentifiers
#if compiler(>=6.2)
import AVFAudio
import Speech
#endif

/// Native File menu only. No browser input, bookmarks or automatic note writes.
@MainActor
final class NoteTranscriber {
    private var picker: NSOpenPanel?
    private var sheet: NSWindow?
    private var stop: (() -> Void)?

    func open(from window: NSWindow) {
        guard picker == nil, sheet == nil, window.attachedSheet == nil else { return }
        #if compiler(>=6.2)
        if #available(macOS 26, *), SpeechTranscriber.isAvailable {
            let panel = NSOpenPanel()
            panel.title = "Transcribe Recording"
            panel.prompt = "Review"
            panel.message = "Choose audio stored on this Mac, up to 2 hours and 64 MB. You’ll review the language and permission before transcription."
            panel.allowedContentTypes = [.audio]
            panel.canChooseDirectories = false
            panel.canChooseFiles = true
            panel.allowsMultipleSelection = false
            panel.resolvesAliases = false
            picker = panel
            panel.beginSheetModal(for: window) { [weak self, weak panel, weak window] result in
                guard let self, let panel, self.picker === panel else { return }
                self.picker = nil
                guard result == .OK, panel.urls.count == 1, let url = panel.url, let window else { return }
                let job = RecordingJob()
                let review = RecordingSheet(job: job, name: url.lastPathComponent) { [weak self] in self?.cancel() }
                let sheet = NSWindow(contentViewController: NSHostingController(rootView: review))
                sheet.title = "Transcribe Recording"
                sheet.styleMask = [.titled]
                sheet.isReleasedWhenClosed = false
                sheet.isRestorable = false
                self.sheet = sheet
                self.stop = { job.cancel() }
                window.beginSheet(sheet) { [weak self, weak sheet] _ in
                    guard let sheet, self?.sheet === sheet else { return }
                    self?.cancel()
                }
                job.prepare(url)
            }
            return
        }
        #endif
        let alert = NSAlert()
        alert.messageText = "On-device transcription is unavailable"
        alert.informativeText = "You’ll need macOS 26 or later on a supported Mac and an installed speech language. You can still type or paste a transcript into Notes."
        sheet = alert.window
        alert.beginSheetModal(for: window) { [weak self, weak sheet] _ in
            if self?.sheet === sheet { self?.sheet = nil }
        }
    }

    func cancel() {
        let panel = picker, review = sheet
        picker = nil
        sheet = nil
        stop?()
        stop = nil
        panel?.cancel(nil)
        if let review { review.sheetParent?.endSheet(review) }
    }
}

enum RecordingIssue: String, Error {
    case local = "Choose a regular audio file saved locally on this Mac. Move a copy out of cloud storage or shared folders first."
    case changed = "The recording changed. Close this window and choose the file again."
    case length = "Choose a recording up to 2 hours long and 64 MB in size."
    case format = "This recording couldn’t be read. Try an unprotected mono or stereo M4A, MP3 or WAV file."
    case missing = "No installed speech language is available for this recording. Luma only uses installed languages. You can still type or paste a transcript into Notes."
    case empty = "No speech was recognized. Check the recording and try the language spoken in it."
    case textLimit = "This transcript is too large to review here. Try a shorter recording."
}

/// Recheck identity before decoding. An alias, cloud placeholder or network
/// mount must never turn file selection into a request to fetch a recording.
struct LocalRecording: Equatable, Sendable {
    let url: URL
    private let device: dev_t, inode: ino_t, size: Int64, modified: Int, nanos: Int
    static let maxBytes: Int64 = 64 * 1024 * 1024
    static let maxText = 1_048_576

    static func allows(_ url: URL) -> Bool {
        let path = url.path
        return url.isFileURL && (url.host ?? "").isEmpty && url.user == nil && url.password == nil &&
            url.port == nil && url.query == nil && url.fragment == nil && !url.hasDirectoryPath &&
            path.hasPrefix("/") && !path.hasPrefix("//") && !path.utf8.contains(0) &&
            !path.contains("/Library/CloudStorage/") && !path.contains("/Library/Mobile Documents/")
    }

    init(_ source: URL) throws {
        guard Self.allows(source) else { throw RecordingIssue.local }
        var info = stat()
        guard fstatat(AT_FDCWD, source.path, &info, AT_SYMLINK_NOFOLLOW_ANY) == 0,
              info.st_mode & S_IFMT == S_IFREG else { throw RecordingIssue.local }
        var fresh = source
        fresh.removeAllCachedResourceValues()
        let keys: Set<URLResourceKey> = [.volumeIsLocalKey, .isAliasFileKey, .isUbiquitousItemKey]
        guard let values = try? fresh.resourceValues(forKeys: keys), values.volumeIsLocal == true,
              values.isAliasFile != true, values.isUbiquitousItem != true else { throw RecordingIssue.local }
        guard info.st_size > 0 else { throw RecordingIssue.format }
        guard info.st_size <= Self.maxBytes else { throw RecordingIssue.length }
        url = source
        device = info.st_dev
        inode = info.st_ino
        size = info.st_size
        modified = info.st_mtimespec.tv_sec
        nanos = info.st_mtimespec.tv_nsec
    }

    static func checkAudio(frames: Int64, rate: Double, channels: UInt32) throws {
        guard frames > 0, (8_000...192_000).contains(rate), (1...2).contains(channels) else {
            throw RecordingIssue.format
        }
        guard Double(frames) <= rate * 7_200 else { throw RecordingIssue.length }
    }

    static func copyText(_ text: String, selection: NSRange) -> String? {
        let value = text as NSString
        guard !text.isEmpty, text.utf8.count <= maxText,
              (0...value.length).contains(selection.location),
              (0...(value.length - selection.location)).contains(selection.length) else { return nil }
        if selection.length == 0 { return text }
        guard value.rangeOfComposedCharacterSequences(for: selection) == selection else { return nil }
        return value.substring(with: selection)
    }
}

#if compiler(>=6.2)
@available(macOS 26, *)
private enum LocalSpeech {
    static func prepare(_ url: URL) async throws -> (LocalRecording, [Locale]) {
        let recording = try LocalRecording(url)
        try Task.checkCancellation()
        let languages = await SpeechTranscriber.installedLocales.sorted {
            name($0).localizedStandardCompare(name($1)) == .orderedAscending
        }
        guard !languages.isEmpty else { throw RecordingIssue.missing }
        return (recording, languages)
    }

    static func name(_ locale: Locale) -> String {
        Locale.current.localizedString(forIdentifier: locale.identifier) ?? locale.identifier
    }

    static func transcribe(_ recording: LocalRecording, _ language: Locale) async throws -> String {
        try Task.checkCancellation()
        guard SpeechTranscriber.isAvailable, await SpeechTranscriber.installedLocales.contains(language)
        else { throw RecordingIssue.missing }
        let transcriber = SpeechTranscriber(locale: language, preset: .transcription)
        guard await AssetInventory.status(forModules: [transcriber]) == .installed else { throw RecordingIssue.missing }
        try Task.checkCancellation()
        guard try LocalRecording(recording.url) == recording else { throw RecordingIssue.changed }
        let file = try AVAudioFile(forReading: recording.url)
        guard try LocalRecording(recording.url) == recording else { throw RecordingIssue.changed }
        try LocalRecording.checkAudio(frames: file.length, rate: file.processingFormat.sampleRate,
                                     channels: file.processingFormat.channelCount)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        return try await withTaskCancellationHandler {
            do {
                try Task.checkCancellation()
                let results = transcriber.results
                try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
                var text = ""
                for try await result in results where result.isFinal {
                    try Task.checkCancellation()
                    text += String(result.text.characters)
                    guard text.utf8.count <= LocalRecording.maxText else { throw RecordingIssue.textLimit }
                }
                try Task.checkCancellation()
                let transcript = text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !transcript.isEmpty else { throw RecordingIssue.empty }
                return transcript
            } catch {
                if !Task.isCancelled { await analyzer.cancelAndFinishNow() }
                throw error
            }
        } onCancel: {
            Task { await analyzer.cancelAndFinishNow() }
        }
    }
}
#endif

#if compiler(>=6.2)
@available(macOS 26, *)
@MainActor
final class RecordingJob: ObservableObject {
    enum Phase { case loading, ready, working, finished, failed, closed }
    @Published private(set) var phase = Phase.loading
    @Published var language = Locale.current
    @Published var confirmed = false
    @Published var message = ""
    private(set) var languages: [Locale] = []
    private var file: LocalRecording?
    private var task: Task<Void, Never>?
    fileprivate var editor: TranscriptEditor?

    func prepare(_ url: URL) {
        guard phase == .loading, task == nil else { return }
        task = Task { [weak self] in
            do {
                let (recording, choices) = try await LocalSpeech.prepare(url)
                guard !Task.isCancelled else { return }
                self?.offer(recording, choices)
            } catch {
                if !Task.isCancelled { self?.fail(error) }
            }
        }
    }

    func offer(_ recording: LocalRecording, _ choices: [Locale]) {
        guard phase == .loading, let first = choices.first else { return }
        file = recording
        languages = choices
        let preferred = Locale.current.language
        language = choices.first { $0.language == preferred } ??
            choices.first { $0.language.languageCode == preferred.languageCode } ?? first
        phase = .ready
    }

    func start(using transcribe: @escaping @Sendable (LocalRecording, Locale) async throws -> String = {
        try await LocalSpeech.transcribe($0, $1)
    }) {
        guard phase == .ready, confirmed, let file, languages.contains(language) else { return }
        phase = .working
        message = ""
        task = Task { [weak self, language] in
            do {
                try Task.checkCancellation()
                let text = try await transcribe(file, language)
                guard !Task.isCancelled, let self, phase == .working else { return }
                let editor = TranscriptEditor(frame: NSRect(x: 0, y: 0, width: 480, height: 160))
                editor.string = text
                editor.report = { [weak self] message in
                    self?.message = message
                    if !message.isEmpty { AccessibilityNotification.Announcement(message).post() }
                }
                self.editor = editor
                phase = .finished
                AccessibilityNotification.Announcement("Transcript ready to edit.").post()
            } catch {
                if !Task.isCancelled { self?.fail(error) }
            }
        }
    }

    private func fail(_ error: Error) {
        let issue = error as? RecordingIssue ?? .format
        message = issue.rawValue
        phase = issue == .empty ? .ready : .failed
        AccessibilityNotification.Announcement(message).post()
    }

    func cancel() {
        task?.cancel()
        task = nil
        file = nil
        editor?.report = nil
        editor?.string = ""
        editor = nil
        phase = .closed
    }
}

/// Explicit copies stay on this Mac. The transient marker also excludes
/// them from Luma's optional clipboard history, including Command-C.
@available(macOS 26, *)
fileprivate final class TranscriptEditor: NSTextView {
    var report: ((String) -> Void)?

    @discardableResult
    func copyReview() -> Bool {
        let selection = selectedRange()
        guard selectedRanges.count == 1, let value = LocalRecording.copyText(string, selection: selection) else {
            report?("Choose a single passage or a nonempty transcript up to 1 MB.")
            return false
        }
        let item = NSPasteboardItem()
        guard item.setData(Data(), forType: .init("org.nspasteboard.TransientType")),
              item.setString(value, forType: .string) else { report?("Couldn’t prepare the copy."); return false }
        let board = NSPasteboard.general
        board.prepareForNewContents(with: .currentHostOnly)
        let copied = board.writeObjects([item])
        let success = selection.length == 0 ? "Transcript copied." : "Selection copied."
        report?(copied ? success + " Paste it into your note." : "Couldn’t copy the text. Try again.")
        return copied
    }

    override func copy(_ sender: Any?) {
        if selectedRange().length > 0 { copyReview() }
    }

    override func cut(_ sender: Any?) {
        if selectedRange().length > 0, copyReview() { delete(sender) }
    }

    override func didChangeText() {
        super.didChangeText()
        report?("")
    }
}

@available(macOS 26, *)
private struct TranscriptField: NSViewRepresentable {
    let editor: TranscriptEditor

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView(frame: editor.frame)
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        editor.isRichText = false
        editor.importsGraphics = false
        editor.allowsUndo = true
        editor.writingToolsBehavior = .none
        editor.isAutomaticDataDetectionEnabled = false
        editor.isAutomaticLinkDetectionEnabled = false
        editor.isContinuousSpellCheckingEnabled = false
        editor.isAutomaticTextReplacementEnabled = false
        editor.font = .systemFont(ofSize: 14)
        editor.textContainerInset = .init(width: 9, height: 10)
        editor.isVerticallyResizable = true
        editor.isHorizontallyResizable = false
        editor.autoresizingMask = [.width]
        editor.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        editor.textContainer?.containerSize = editor.maxSize
        editor.textContainer?.widthTracksTextView = true
        editor.setAccessibilityLabel("Editable transcript")
        scroll.documentView = editor
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {}
}

@available(macOS 26, *)
private struct RecordingSheet: View {
    @ObservedObject var job: RecordingJob
    let name: String
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                Image(systemName: "waveform.badge.mic")
                    .font(.title).foregroundStyle(.teal)
                    .frame(width: 46, height: 46)
                    .background(.teal.opacity(0.11), in: RoundedRectangle(cornerRadius: 13))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(job.phase == .finished ? "Review transcript" : "Transcribe recording")
                        .font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                    Text(verbatim: name).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
                Spacer()
                Label("On this Mac", systemImage: "lock.fill")
                    .font(.callout.weight(.medium)).foregroundStyle(.secondary).fixedSize()
            }
            Divider()
            switch job.phase {
            case .loading, .working:
                Spacer()
                HStack(spacing: 12) {
                    ProgressView().controlSize(.small)
                    Text(job.phase == .loading ? "Checking installed languages…" : "Transcribing on this Mac…")
                }.frame(maxWidth: .infinity)
                Spacer()
            case .ready:
                Text("Choose the language spoken in the recording. Audio stays on this Mac. Luma uses only installed languages and doesn’t save a transcript.")
                    .fixedSize(horizontal: false, vertical: true)
                Picker("Language", selection: $job.language) {
                    ForEach(job.languages, id: \.identifier) { option in
                        Text(LocalSpeech.name(option)).tag(option)
                    }
                }
                Toggle("I have permission to transcribe everyone in this recording.", isOn: $job.confirmed)
                    .toggleStyle(.checkbox)
                if !job.message.isEmpty { Text(job.message).font(.callout) }
                Spacer(minLength: 0)
            case .finished:
                if let editor = job.editor {
                    TranscriptField(editor: editor)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(.separator))
                }
                Text("Edit any mistakes. Copy uses your selection or the whole transcript. Closing this window discards the text.")
                    .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            case .failed:
                Spacer()
                Label(job.message, systemImage: "exclamationmark.circle")
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
            case .closed:
                Spacer()
            }
            HStack {
                if job.phase == .finished { Text(job.message).font(.callout) }
                Spacer()
                Button(job.phase == .finished || job.phase == .failed ? "Close" : "Cancel", action: close)
                    .keyboardShortcut(.cancelAction)
                if job.phase == .ready {
                    Button("Transcribe") { job.start() }
                        .buttonStyle(.borderedProminent).disabled(!job.confirmed)
                } else if job.phase == .finished {
                    Button("Copy") { job.editor?.copyReview() }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
        .padding(22)
        .frame(width: 540, height: 352, alignment: .topLeading)
    }
}
#endif
