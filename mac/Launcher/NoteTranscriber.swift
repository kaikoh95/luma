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

    func open(from window: NSWindow, recording: URL? = nil) {
        guard picker == nil, sheet == nil, window.attachedSheet == nil else { return }
        #if compiler(>=6.2)
        if #available(macOS 26, *), SpeechTranscriber.isAvailable {
            if let recording {
                prepare(recording, in: window)
                return
            }
            let panel = NSOpenPanel()
            panel.title = "Transcribe Recording"
            panel.prompt = "Review"
            panel.message = "Choose local audio or an MP4 with sound, up to 2 hours and 64 MB. You’ll review the language and permission before transcription."
            panel.allowedContentTypes = [.audio, .mpeg4Movie]
            panel.canChooseDirectories = false
            panel.canChooseFiles = true
            panel.allowsMultipleSelection = false
            panel.resolvesAliases = false
            picker = panel
            panel.beginSheetModal(for: window) { [weak self, weak panel, weak window] result in
                guard let self, let panel, self.picker === panel else { return }
                self.picker = nil
                guard result == .OK, panel.urls.count == 1, let url = panel.url, let window else { return }
                self.prepare(url, in: window)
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

    #if compiler(>=6.2)
    @available(macOS 26, *)
    private func prepare(_ url: URL, in window: NSWindow) {
        let job = RecordingJob()
        let review = RecordingSheet(job: job, name: url.lastPathComponent) { [weak self] in self?.cancel() }
        let sheet = NSWindow(contentViewController: NSHostingController(rootView: review))
        sheet.title = "Transcribe Recording"
        sheet.styleMask = [.titled]
        sheet.isReleasedWhenClosed = false
        sheet.isRestorable = false
        self.sheet = sheet
        stop = { job.cancel() }
        window.beginSheet(sheet) { [weak self, weak sheet] _ in
            guard let sheet, self?.sheet === sheet else { return }
            self?.cancel()
        }
        job.prepare(url)
    }
    #endif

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
    case local = "Choose a recording saved locally on this Mac. Move a copy out of cloud storage or shared folders first."
    case changed = "The recording changed. Close this window and choose the file again."
    case length = "Choose a recording up to 2 hours long and 64 MB in size."
    case format = "This recording couldn’t be read. Choose a recording with mono or stereo audio, such as M4A, MP4, MP3 or WAV."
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
        guard !text.isEmpty, selection.length <= maxText,
              (0...value.length).contains(selection.location),
              (0...(value.length - selection.location)).contains(selection.length) else { return nil }
        if selection.length == 0 { return text.utf8.count <= maxText ? text : nil }
        guard value.rangeOfComposedCharacterSequences(for: selection) == selection else { return nil }
        let passage = value.substring(with: selection)
        return passage.utf8.count <= maxText ? passage : nil
    }
}

/// Match the Notes text area without scanning a long transcript on every selection.
struct TranscriptSize: Equatable {
    let total: Int, selected: Int
    var summary: String {
        selected > 0 ? "\(selected.formatted()) selected of \(total.formatted())" : "\(total.formatted()) characters"
    }
    var hint: String {
        let copied = selected > 0 ? selected : total
        if copied > 160_000 { return "Select up to 160,000 characters to paste into Notes." }
        if copied > 4_500 { return "In Notes, review passages of up to 4,500 characters." }
        return "Paste into Review a transcript in Notes."
    }
}

enum TranscriptExport: String, LocalizedError {
    case empty = "Enter text before saving."
    case length = "Shorten the transcript to 1 MB or copy a selection."
    case location = "Choose a local folder on this Mac and a new .txt filename."
    case exists = "Choose another name. Existing files stay unchanged."
    case failed = "Couldn’t save the transcript. Try a different local folder."

    var errorDescription: String? { rawValue }

    static func check(_ text: String) throws {
        guard text.utf8.count <= LocalRecording.maxText else { throw length }
        guard !text.allSatisfy(\.isWhitespace) else { throw empty }
    }

    // The panel validates without creating a file. After approval, reopen the
    // directory and create exclusively so a replacement cannot be overwritten.
    static func validate(_ url: URL) throws {
        try inFolder(url) { _, _ in }
    }

    private static func inFolder(_ url: URL, perform: (Int32, String) throws -> Void) throws {
        let name = url.lastPathComponent
        guard LocalRecording.allows(url), url.pathExtension.lowercased() == "txt",
              !name.hasPrefix("."), !name.contains("/") else { throw location }
        var parent = url.deletingLastPathComponent()
        let folder = open(parent.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY)
        guard folder >= 0 else { throw location }
        defer { close(folder) }
        parent.removeAllCachedResourceValues()
        var volume = statfs(), entry = stat()
        guard fstatfs(folder, &volume) == 0, volume.f_flags & UInt32(MNT_LOCAL) != 0,
              let values = try? parent.resourceValues(forKeys: [.isUbiquitousItemKey]),
              values.isUbiquitousItem != true else { throw location }
        guard fstatat(folder, name, &entry, AT_SYMLINK_NOFOLLOW) != 0 else { throw exists }
        guard errno == ENOENT else { throw location }
        try perform(folder, name)
    }

    static func write(_ text: String, to url: URL) throws {
        try check(text)
        try inFolder(url) { folder, name in
            let fd = openat(folder, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
            guard fd >= 0 else { throw errno == EEXIST ? exists : failed }
            let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            do {
                try file.write(contentsOf: Data(text.utf8))
                try file.close()
            } catch {
                // On a partial write, clean up only the newly created file.
                var opened = stat(), current = stat()
                if fstat(fd, &opened) == 0, fstatat(folder, name, &current, AT_SYMLINK_NOFOLLOW) == 0,
                   opened.st_dev == current.st_dev, opened.st_ino == current.st_ino {
                    unlinkat(folder, name, 0)
                }
                throw failed
            }
        }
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
        // installedLocales is authoritative for this recognizer. On macOS
        // 26.0 an installed, working locale can still report .supported in
        // AssetInventory. Never start an asset download from this path.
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
        editor?.endReview()
        editor = nil
        phase = .closed
    }
}

/// Explicit copies stay on this Mac. The transient marker also excludes
/// them from Luma's optional clipboard history, including Command-C.
@available(macOS 26, *)
fileprivate final class TranscriptEditor: NSTextView, NSOpenSavePanelDelegate {
    var report: ((String) -> Void)?
    private var destination: NSSavePanel?

    var reviewSize: TranscriptSize {
        TranscriptSize(total: textStorage?.length ?? 0, selected: selectedRanges.count == 1 ? selectedRange().length : 0)
    }

    func saveText() {
        guard destination == nil, let window, window.attachedSheet == nil else { return }
        do { try TranscriptExport.check(string) }
        catch { report?((error as? TranscriptExport ?? .failed).rawValue); return }
        report?("")
        let panel = NSSavePanel()
        panel.title = "Save Transcript"
        panel.message = "Save the full edited transcript as UTF-8 text in a new local file. The audio stays separate."
        panel.allowedContentTypes = [.plainText]
        panel.allowsOtherFileTypes = false
        panel.isExtensionHidden = false
        panel.nameFieldStringValue = "Luma transcript " + Date.now.formatted(.iso8601).replacingOccurrences(of: ":", with: "-") + ".txt"
        panel.delegate = self
        destination = panel
        panel.beginSheetModal(for: window) { [weak self, weak panel, weak window] result in
            guard let self, let panel, self.destination === panel else { return }
            self.destination = nil
            guard result == .OK, let url = panel.url, let window, self.window === window else { return }
            do {
                try TranscriptExport.write(self.string, to: url)
                self.report?("Saved the full transcript as a text file.")
            } catch {
                self.report?((error as? TranscriptExport ?? .failed).rawValue)
            }
        }
    }

    func panel(_ sender: Any, validate url: URL) throws {
        try TranscriptExport.validate(url)
    }

    func endReview() {
        let panel = destination
        destination = nil
        panel?.delegate = nil
        panel?.cancel(nil)
        report = nil
        undoManager?.removeAllActions(withTarget: self)
        string = ""
    }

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
        report?(copied ? success : "Couldn’t copy the text. Try again.")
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
        editor.isAutomaticSpellingCorrectionEnabled = false
        editor.isAutomaticTextCompletionEnabled = false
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
    @State private var size = TranscriptSize(total: 0, selected: 0)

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
                Text("Choose the language spoken in the recording. Audio stays on this Mac. Luma uses installed languages and won’t save the transcript unless you ask.")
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
                        .onAppear { size = editor.reviewSize }
                        .onReceive(NotificationCenter.default.publisher(for: NSTextView.didChangeSelectionNotification, object: editor)) { _ in
                            size = editor.reviewSize
                        }
                        .onReceive(NotificationCenter.default.publisher(for: NSText.didChangeNotification, object: editor)) { _ in
                            size = editor.reviewSize
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(.separator))
                }
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(size.summary).monospacedDigit().fontWeight(.medium)
                            .help("Some emoji count as more than one character, just as they do in Notes.")
                        Spacer()
                        Text(size.hint).foregroundStyle(.secondary)
                    }
                    Text("Save Text writes the entire edited transcript. Copy puts your selection or all text on this Mac’s clipboard. Closing clears this draft. Files and clipboard copies remain.")
                        .foregroundStyle(.secondary)
                }
                .font(.callout).fixedSize(horizontal: false, vertical: true)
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
                    Button("Save Text…") { job.editor?.saveText() }
                        .keyboardShortcut("s", modifiers: .command)
                    Button(size.selected > 0 ? "Copy Selection" : "Copy") { job.editor?.copyReview() }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
        .padding(22)
        .frame(width: 620, height: 460, alignment: .topLeading)
    }
}
#endif
