import JavaScriptCore
import WebKit

// No WebKit page, microphone, permission prompt, download or GUI. Use a mock
// recorder in a standalone JS context and disposable files for the save policy.
@main
@MainActor
struct NoteAudioTests {
    static func main() async throws {
        let home = LocalServer.origin, notes = home.appendingPathComponent("notes")
        precondition(NoteAudio.local(scheme: "http", host: "127.0.0.1", port: 9043))
        for (scheme, host, port) in [("https","127.0.0.1",9043), ("http","localhost",9043), ("http","127.0.0.1",80)] {
            precondition(!NoteAudio.local(scheme: scheme, host: host, port: port))
        }
        precondition(NoteAudio.allowed(page: notes, frame: home, main: true))
        precondition(NoteAudio.allowed(page: notes, frame: notes, main: true))
        precondition(!NoteAudio.allowed(page: notes, frame: notes, main: false))
        precondition(!NoteAudio.isEditor(notes))
        for id in ["new", UUID().uuidString, UUID().uuidString.lowercased()] {
            let editor = URL(string: notes.absoluteString + "#note/" + id)
            precondition(NoteAudio.isEditor(editor))
            precondition(NoteAudio.allowed(page: editor, frame: home, main: true))
            precondition(!NoteAudio.allowed(page: editor, frame: home, main: false))
            precondition(!NoteAudio.allowed(page: editor, frame: home.appendingPathComponent("linked/notes"), main: true))
        }
        for url in [nil, home.appendingPathComponent("linked"), home.appendingPathComponent("linked/notes"),
                    home.appendingPathComponent("install"), URL(string: "http://127.0.0.1:9000/notes"),
                    URL(string: "http://other@127.0.0.1:9043/notes"), URL(string: "https://example.invalid/notes")] {
            precondition(!NoteAudio.allowed(page: url, frame: notes, main: true))
            precondition(!NoteAudio.allowed(page: notes, frame: url, main: true))
        }
        for path in ["", "settings", "notes/", "notes?q=1", "notes#link", "%6Eotes", "notes#note/",
                     "notes#note/%6Eew", "notes#note/new/", "notes#note/new?x", "notes#note/other",
                     "notes?q=1#note/new", "notes#note/00000000000000000000000000000000",
                     "linked/notes#note/new", "notes#organizer/note/new"] {
            precondition(!NoteAudio.allowed(page: URL(string: home.absoluteString + path), frame: home, main: true))
        }

        for type: WKMediaCaptureType in [.camera, .cameraAndMicrophone, .microphone] {
            let answer = await NoteAudio.decision(type, eligible: { true }, gesture: { true })
            precondition(answer == (type == .microphone ? .prompt : .deny))
        }
        var eligible = true
        let stale = await NoteAudio.decision(.microphone, eligible: { eligible }, gesture: { eligible = false; return true })
        let hidden = await NoteAudio.decision(.microphone, eligible: { false }, gesture: { true })
        let noClick = await NoteAudio.decision(.microphone, eligible: { true }, gesture: { false })
        precondition(stale == .deny && hidden == .deny && noClick == .deny)
        checkControls()
        try checkDownload()
        print("Passed Notes editor routes, transcript import policy, trusted controls, microphone and audio saving.")
    }

    static func checkControls() {
        let js = JSContext()!
        js.exceptionHandler = { _, error in fatalError(error?.toString() ?? "Script failed") }
        js.evaluateScript("""
            let tick = 0, click, consent = false
            const performance = {now: () => tick}, location = {href: '\(NoteAudio.page.absoluteString)'}
            const document = {hidden: false, addEventListener: (_, callback) => click = callback}
            const root = {isConnected: true, dataset: {state:'setup'},
                querySelector: s => s === 'audio' ? {src:'matching'} : consent}
            function tap(nr, trusted = true) {
                const button = {dataset:{nr},closest: () => root}
                click({isTrusted: trusted, target:{closest: s => s.includes('[data-nr]') ? button : null}})
            }
            const file = {isConnected: true, multiple: false}
            function choose(trusted = true) {
                const input = {querySelector: () => file}
                const button = {closest: s => s === '.ns-import' ? input : null}
                click({isTrusted: trusted, target:{closest: s => s.includes('button.ns-pick') ? button : null}})
            }
            """)
        js.evaluateScript(NoteAudio.gestures)
        func expect(_ code: String, _ answer: Bool) {
            let actual = js.evaluateScript(code)
            precondition(actual?.isBoolean == true && actual?.toBool() == answer, code)
        }
        expect("tap('start'); root.dataset.state='asking'; checkNoteAction('prompt')", false)
        expect("consent=true; root.dataset.state='setup'; tap('start', false); root.dataset.state='asking'; checkNoteAction('prompt')", false)
        expect("root.dataset.state='setup'; tap('start'); root.dataset.state='asking'; checkNoteAction('prompt')", true)
        expect("checkNoteAction('prompt')", false)
        expect("root.dataset.state='recording'; checkNoteAction('capture')", true)
        expect("checkNoteAction('capture')", false)
        expect("root.dataset.state='setup'; tap('start'); root.dataset.state='asking'; tick+=120001; checkNoteAction('prompt')", false)
        expect("root.dataset.state='setup'; tap('start'); root.dataset.state='asking'; checkNoteAction('clear'); checkNoteAction('capture')", false)
        expect("root.dataset.state='setup'; tap('start'); root.dataset.state='recording'; checkNoteAction('capture')", true)
        expect("root.dataset.state='ready'; tap('download',false); checkNoteAction('save','matching')", false)
        expect("tap('download'); checkNoteAction('save','other')", false)
        expect("tap('download'); checkNoteAction('save','matching')", true)
        expect("checkNoteAction('save','matching')", false)
        expect("tap('download'); tick+=5001; checkNoteAction('save','matching')", false)
        expect("tap('download'); location.href='other'; checkNoteAction('save','matching')", false)
        let url = NoteAudio.page.absoluteString
        let id = UUID().uuidString
        expect("location.href='\(url)'; choose(); checkNoteAction('pick')", false)
        expect("location.href='\(url)#note/new'; choose(false); checkNoteAction('pick')", false)
        expect("choose(); tick+=5001; checkNoteAction('pick')", false)
        expect("file.multiple=true; choose(); checkNoteAction('pick')", false)
        expect("file.multiple=false; choose(); checkNoteAction('pick')", true)
        expect("file.isConnected=false; checkNoteAction('picked')", false)
        expect("file.isConnected=true; choose(); checkNoteAction('pick')", true)
        expect("location.href='\(url)#note/\(id)'; checkNoteAction('picked')", true)
        expect("checkNoteAction('picked')", false)
        expect("choose(); checkNoteAction('pick')", true)
        expect("location.href='\(url)#note/new'; checkNoteAction('picked')", false)
        expect("root.dataset.state='setup'; tap('start'); root.dataset.state='recording'; checkNoteAction('capture')", true)
        expect("location.href='\(url)#note/\(id)'; checkNoteAction('active')", true)
        expect("root.isConnected=false; checkNoteAction('active')", false)
        expect("root.isConnected=true; root.dataset.state='ready'; tap('download'); checkNoteAction('save','matching')", true)
        expect("tap('download'); location.href='\(url)#note/new'; checkNoteAction('save','matching')", false)
        expect("location.href='\(url)#note/new?x'; choose(); checkNoteAction('pick')", false)
    }

    static func checkDownload() throws {
        let blob = URL(string: "blob:" + LocalServer.origin.absoluteString + UUID().uuidString)!
        precondition(NoteAudio.isLocalBlob(blob))
        for value in ["https://example.invalid/a", "blob:null/" + UUID().uuidString,
                      "blob:http://127.0.0.1:9044/" + UUID().uuidString, blob.absoluteString + "?x"] {
            precondition(!NoteAudio.isLocalBlob(URL(string: value)))
        }
        func ext(_ mime: String, _ size: Int = 100) -> String? {
            NoteAudio.audioExtension(URLResponse(url: blob, mimeType: mime, expectedContentLength: size, textEncodingName: nil))
        }
        precondition(ext("audio/mp4;codecs=mp4a.40.2") == "m4a")
        precondition(ext("audio/webm", 64*1024*1024) == "webm")
        precondition(ext("audio/mpeg") == "mp3" && ext("video/mp4") == "mp4")
        precondition(ext("audio/mpeg", 0) == nil && ext("audio/mp4", 64*1024*1024+1) == nil)
        precondition(ext("text/html") == nil && ext("application/octet-stream") == nil)
        let fm = FileManager.default, folder = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: folder) }
        let url = folder.appendingPathComponent("demo.m4a")
        precondition(NoteAudio.newFile(url, ext: "m4a") && !NoteAudio.newFile(url, ext: "mp3"))
        try Data("example".utf8).write(to: url)
        precondition(!NoteAudio.newFile(url, ext: "m4a"))
        let link = folder.appendingPathComponent("broken.m4a")
        try fm.createSymbolicLink(at: link, withDestinationURL: folder.appendingPathComponent("missing"))
        precondition(!NoteAudio.newFile(link, ext: "m4a"))
        precondition(!NoteAudio.transcriptFile(url))
        for suffix in ["txt", "vtt", "SRT", "json", "csv", "md"] {
            let target = folder.appendingPathComponent("transcript." + suffix)
            try Data("Test".utf8).write(to: target)
            precondition(NoteAudio.transcriptFile(target) == !["csv", "md"].contains(suffix))
        }
        let large = folder.appendingPathComponent("large.json")
        try Data(count: 2 * 1024 * 1024).write(to: large)
        precondition(NoteAudio.transcriptFile(large))
        try Data(count: 2 * 1024 * 1024 + 1).write(to: large)
        precondition(!NoteAudio.transcriptFile(large))
        let symlink = folder.appendingPathComponent("link.txt")
        try fm.createSymbolicLink(at: symlink, withDestinationURL: folder.appendingPathComponent("transcript.txt"))
        precondition(!NoteAudio.transcriptFile(symlink))
        precondition(!NoteAudio.transcriptFile(URL(string: "https://example.invalid/f.txt")!))
    }
}
