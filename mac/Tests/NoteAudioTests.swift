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
            for prefix in ["/", "#note/"] {
                let editor = URL(string: notes.absoluteString + prefix + id)
                precondition(NoteAudio.isEditor(editor))
                precondition(NoteAudio.allowed(page: editor, frame: home, main: true))
                precondition(NoteAudio.allowed(page: editor, frame: editor, main: true))
                precondition(!NoteAudio.allowed(page: editor, frame: home, main: false))
                precondition(!NoteAudio.allowed(page: editor, frame: home.appendingPathComponent("linked/notes"), main: true))
            }
        }
        for url in [nil, home.appendingPathComponent("linked"), home.appendingPathComponent("linked/notes"),
                    home.appendingPathComponent("install"), URL(string: "http://127.0.0.1:9000/notes"),
                    URL(string: "http://other@127.0.0.1:9043/notes"), URL(string: "https://example.invalid/notes")] {
            precondition(!NoteAudio.allowed(page: url, frame: notes, main: true))
            precondition(!NoteAudio.allowed(page: notes, frame: url, main: true))
        }
        for path in ["", "settings", "notes/", "notes?q=1", "notes#link", "%6Eotes", "notes#note/",
                     "notes/%6Eew", "notes/new/", "notes/new?x", "notes/new#note/new", "notes/other", "linked/notes/new",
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
        checkDiagramExport()
        checkTake()
        try checkDownload()
        print("Passed Notes editor routes, imports, attachments, diagram exports, trusted controls, microphone and audio saving.")
    }

    static func checkDiagramExport() {
        let home = LocalServer.origin
        for route in ["chats", "notes", "notes/new", "workflows"] {
            let page = home.appendingPathComponent(route)
            precondition(ChatFilePicker.allows(frame: home, page: page, main: true))
            precondition(!ChatFilePicker.allows(frame: home, page: page, main: false))
            precondition(!ChatFilePicker.allows(frame: home.appendingPathComponent("linked"), page: page, main: true))
            precondition(!ChatFilePicker.allows(frame: home, page: home.appendingPathComponent("linked/" + route), main: true))
        }
        let js = JSContext()!
        js.exceptionHandler = { _, error in fatalError(error?.toString() ?? "Script failed") }
        js.evaluateScript("""
            let tick = 0, click, focus = true, shown = true
            const performance = {now: () => tick}
            const location = {origin:'http://127.0.0.1:9043', href:'http://127.0.0.1:9043/workflows'}
            const document = {hidden:false, hasFocus:()=>focus, addEventListener:(name, callback)=>{
                if (name === 'click') click = callback
            }}
            const group = {}, url = 'blob:' + location.origin + '/\(UUID().uuidString)'
            const button = {parentElement:group, isConnected:true, dataset:{diagramExport:'png'},
                matches:s=>s.startsWith('.diagram-exports > button') && ['png','json'].includes(button.dataset.diagramExport),
                closest:s=>button.matches(s)?button:null, getClientRects:()=>shown?[{}]:[]}
            function tap(format = 'png', changes = {}) {
                button.dataset.diagramExport = format
                click({isTrusted:true, target:button, button:0, ...changes})
            }
            function exportLink(download = 'luma-diagram.png', parentElement = group, href = url) {
                const target = {download,parentElement,href,matches:s=>s==='a[download]'}
                click({isTrusted:false,target})
            }
            """)
        js.evaluateScript(DiagramExport.gestures)
        func expect(_ script: String, _ result: Bool) {
            precondition(js.evaluateScript(script)?.toBool() == result, script)
        }
        expect("exportLink(); takeDiagramExport(url)", false)
        for change in ["{isTrusted:false}", "{button:2}", "{defaultPrevented:true}"] {
            expect("tap('png',\(change)); exportLink(); takeDiagramExport(url)", false)
        }
        expect("tap(); tick+=4900; exportLink(); takeDiagramExport(url).diagram==='luma-diagram.png'", true)
        expect("takeDiagramExport(url)", false)
        expect("tap('json'); exportLink('luma-workflow.json'); takeDiagramExport(url).diagram==='luma-workflow.json'", true)
        expect("tap('json'); exportLink(); takeDiagramExport(url)", false)
        expect("tap(); exportLink('other.png'); takeDiagramExport(url)", false)
        expect("tap(); exportLink('luma-workflow.png', {}); takeDiagramExport(url)", false)
        expect("tap(); exportLink(); takeDiagramExport(url+'other')", false)
        expect("takeDiagramExport(url)", false)
        expect("tap(); exportLink(); tick+=5001; takeDiagramExport(url)", false)
        expect("tap(); exportLink(); location.href+='#other'; takeDiagramExport(url)", false)
        expect("tap(); exportLink(); button.isConnected=false; takeDiagramExport(url)", false)
        expect("button.isConnected=true; shown=false; tap(); shown=true; exportLink(); takeDiagramExport(url)", false)
        expect("tap(); exportLink(); focus=false; takeDiagramExport(url)", false)
        expect("focus=true; tap(); exportLink(); document.hidden=true; takeDiagramExport(url)", false)
        expect("document.hidden=false; tap(); exportLink(); takeDiagramExport(''); takeDiagramExport(url)", false)
    }

    static func checkControls() {
        let js = JSContext()!
        js.exceptionHandler = { _, error in fatalError(error?.toString() ?? "Script failed") }
        js.evaluateScript("""
            let tick = 0, click, keydown, consent = false, timeout
            const setTimeout = fn => timeout = fn
            let setups = 0
            globalThis.webkit = {messageHandlers:{lumaMeetingSetup:{postMessage(s){ if (s === 'setup') setups++ }}}}
            const performance = {now: () => tick}, location = {href: '\(NoteAudio.page.absoluteString)'}
            const document = {hidden: false, hasFocus: () => true, addEventListener: (name, callback) => {
                if (name === 'click') click = callback
                if (name === 'keydown') keydown = callback
            }}
            const root = {isConnected: true, dataset: {state:'setup'},
                querySelector: s => s === 'audio' ? {src:'matching'} : consent}
            function tap(nr, trusted = true) {
                const button = {dataset:{nr},closest: () => root}
                click({isTrusted: trusted, target:{closest: s => s.includes('[data-nr]') ? button : null}})
            }
            function save(href = 'matching', parentElement = root) {
                const download = 'Luma-audio-2026-12-16T00-00-00-4b135acc1f99.m4a'
                const link = {href,download,parentElement,matches: s => s === 'a[download]'}
                click({target:link, isTrusted:false})
                return checkNoteAction('save',href) === download
            }
            const file = {isConnected: true, multiple: false, parentElement:{}, closest: () => null,
                matches: s => s === 'input[type=file]' || s.startsWith('.ns-import')}
            const inputClick = target => click({target, isTrusted: false})
            function choose(trusted = true) {
                const input = {querySelector: () => file}
                const button = {closest: s => s === '.ns-import' ? input : null}
                click({isTrusted: trusted, target:{closest: s => s.includes('button.ns-pick') ? button : null}})
                inputClick(file)
            }
            const body = {querySelector: s => s.includes('input.ne-file') ? picker : s.includes('.ne-attach') ? multi : s === '.note-recorder' ? root : menu}
            const picker = {...file, parentElement:body,
                matches: s => s === 'input[type=file]' || s.includes('input.ne-file')}
            const multi = {...file, multiple:true, parentElement:body,
                matches: s => s === 'input[type=file]' || s.includes('input.ne-attach')}
            const attachButton = {getClientRects: () => [{}],
                closest: s => s === '.ne-body' ? body : s.includes('[data-ne-attach]') ? attachButton : null}
            const attach = (trusted = true) => click({button:0, target:attachButton, isTrusted:trusted})
            const anchor = {isConnected:true, download:'Example.pdf', href:'matching-file',
                dataset:{noteFile:'912e6e8e-1b1c-4fba-a8db-19f54ece8698'}, getClientRects: () => [{}],
                matches: s => s.includes('[data-note-file]') && (s.includes('.ne-files') || s.includes('.nl-preview[open]')),
                closest: s => anchor.matches(s) ? anchor : null}
            const follow = (trusted = true) => click({button:0, target:anchor, isTrusted:trusted})
            const fileSave = () => checkNoteAction('save','matching-file')?.attachment === anchor.download
            const item = {id:'choice', shown:true,
                matches: s => s.includes('.ne-commands') && s.includes('[data-command="file"]'),
                getClientRects: () => item.shown ? [{}] : [],
                closest: s => s === '.ne-body' ? body : s.includes('[data-command="file"]') ? item : null}
            const menu = {id:'list', selected:true,
                querySelector: s => menu.selected && s.includes('[aria-selected="true"]') ? item : null}
            const field = {parentElement:body, choice:item.id,
                matches: s => s.includes('.ne-rich') && s.includes('textarea.ne-draft'),
                getAttribute: s => s === 'aria-controls' ? menu.id : field.choice}
            document.activeElement = field
            function command(trusted = true) {
                click({target:item,isTrusted:trusted,button:0})
            }
            function enter(extra = {}) {
                keydown({target:field,isTrusted:true,key:'Enter',...extra})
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
        expect("tap('stop',false); root.dataset.state='ready'; save()", false)
        expect("root.dataset.state='recording'; tap('stop'); root.dataset.state='ready'; save('other')", false)
        expect("root.dataset.state='recording'; tap('stop'); root.dataset.state='ready'; save()", true)
        expect("save()", false)
        expect("root.dataset.state='paused'; tap('stop'); root.dataset.state='ready'; save()", true)
        expect("root.dataset.state='paused'; tap('stop'); root.dataset.state='ready'; tick+=10001; save()", false)
        expect("root.dataset.state='recording'; tap('stop'); root.dataset.state='ready'; tap('confirm'); save()", false)
        expect("root.dataset.state='recording'; tap('stop'); root.dataset.state='ready'; root.isConnected=false; save()", false)
        expect("root.isConnected=true; checkNoteAction('clear'); root.dataset.state='recording'; tap('stop'); root.dataset.state='ready'; save()", false)
        expect("root.dataset.state='ready'; tap('download',false); save()", false)
        expect("tap('download'); save('other')", false)
        expect("tap('download'); save('matching',{})", false)
        expect("tap('download'); checkNoteAction('save','matching')", false)
        expect("tap('download'); save()", true)
        expect("save()", false)
        expect("tap('download'); tick+=5001; save()", false)
        expect("tap('download'); location.href='other'; save()", false)
        let url = NoteAudio.page.absoluteString
        let id = UUID().uuidString
        expect("location.href='\(url)'; choose(); checkNoteAction('pick')", false)
        expect("location.href='\(url)#note/new'; choose(false); checkNoteAction('pick')", false)
        expect("choose(); tick+=5001; checkNoteAction('pick')", false)
        expect("file.multiple=true; choose(); checkNoteAction('pick')", false)
        expect("file.multiple=false; choose(); checkNoteAction('pick') === 'transcript'", true)
        expect("file.isConnected=false; checkNoteAction('picked')", false)
        expect("file.isConnected=true; choose(); checkNoteAction('pick') === 'transcript'", true)
        expect("location.href='\(url)#note/\(id)'; checkNoteAction('picked') === 'transcript'", true)
        expect("checkNoteAction('picked')", false)
        expect("choose(); checkNoteAction('pick') === 'transcript'", true)
        expect("location.href='\(url)/new'; checkNoteAction('picked')", false)
        expect("command(false); inputClick(picker); checkNoteAction('pick')", false)
        expect("command(); inputClick(file); checkNoteAction('pick')", false)
        expect("command(); timeout(); inputClick(picker); checkNoteAction('pick')", false)
        expect("command(); inputClick(picker); tick+=5001; checkNoteAction('pick')", false)
        expect("command(); inputClick(picker); checkNoteAction('pick') === 'text'", true)
        expect("location.href='\(url)/\(id)'; checkNoteAction('picked') === 'text'", true)
        expect("checkNoteAction('picked')", false)
        expect("enter(); inputClick(picker); checkNoteAction('pick') === 'text'", true)
        expect("checkNoteAction('picked') === 'text'", true)
        for change in ["{isTrusted:false}", "{key:'Escape'}", "{ctrlKey:true}", "{isComposing:true}", "{repeat:true}"] {
            expect("enter(\(change)); inputClick(picker); checkNoteAction('pick')", false)
        }
        expect("attach(false); inputClick(multi); checkNoteAction('pick')", false)
        expect("attach(); inputClick(picker); checkNoteAction('pick')", false)
        expect("multi.multiple=false; attach(); inputClick(multi); checkNoteAction('pick')", false)
        expect("multi.multiple=true; attach(); inputClick(multi); checkNoteAction('pick') === 'attachment'", true)
        expect("multi.webkitdirectory=true; checkNoteAction('picked')", false)
        expect("multi.webkitdirectory=false; item.dataset={command:'attach'}; command(); inputClick(multi); checkNoteAction('pick') === 'attachment'", true)
        expect("checkNoteAction('picked') === 'attachment'", true)
        expect("enter(); inputClick(multi); checkNoteAction('pick') === 'attachment'", true)
        expect("multi.isConnected=false; checkNoteAction('picked')", false)
        expect("follow(false); fileSave()", false)
        expect("follow(); fileSave()", true)
        expect("fileSave()", false)
        expect("follow(); anchor.download='changed'; fileSave()", false)
        expect("follow(); tick+=5001; fileSave()", false)
        expect("follow(); location.href='\(url)'; fileSave()", false)
        expect("follow(); fileSave()", true)
        expect("follow(); anchor.isConnected=false; fileSave()", false)
        expect("location.href='\(url)/\(id)'; item.dataset = {command:'screen'}; root.dataset.state='idle'; command(false); enter({repeat:true}); setups===0", true)
        expect("enter(); setups===1", true)
        expect("command(); setups===2", true)
        expect("root.dataset.state='recording'; command(); setups===2", true)
        expect("delete item.dataset; root.dataset.state='setup'; setups===2", true)
        expect("menu.selected=false; enter(); inputClick(picker); checkNoteAction('pick')", false)
        expect("menu.selected=true; field.choice='other'; enter(); inputClick(picker); checkNoteAction('pick')", false)
        expect("item.shown=false; command(); inputClick(picker); checkNoteAction('pick')", false)
        expect("item.shown=true; command(); inputClick(picker); checkNoteAction('pick') === 'text'", true)
        expect("picker.parentElement={}; checkNoteAction('picked')", false)
        expect("picker.parentElement=body; command(); inputClick(picker); checkNoteAction('pick') === 'text'", true)
        expect("picker.isConnected=false; checkNoteAction('picked')", false)
        expect("picker.isConnected=true; command(); inputClick(picker); checkNoteAction('pick') === 'text'", true)
        expect("location.href='\(url)/new'; checkNoteAction('picked')", false)
        expect("root.dataset.state='setup'; tap('start'); root.dataset.state='recording'; checkNoteAction('capture')", true)
        expect("location.href='\(url)/\(id)'; checkNoteAction('active')", true)
        expect("root.isConnected=false; checkNoteAction('active')", false)
        expect("root.isConnected=true; root.dataset.state='ready'; tap('download'); save()", true)
        expect("tap('download'); location.href='\(url)#note/new'; save()", false)
        expect("location.href='\(url)#note/new?x'; choose(); checkNoteAction('pick')", false)
        expect("location.href='\(url)/new?x'; choose(); checkNoteAction('pick')", false)
        // The press posts the take that the page names, and the word of today without one.
        expect("lumaTakeMessage(null)==='setup'", true)
        expect("lumaTakeMessage({getAttribute:()=>null})==='setup'", true)
        expect("lumaTakeMessage({getAttribute:()=>'{'})===null", true)
        expect("lumaTakeMessage({getAttribute:()=>'null'})===null", true)
        expect("(m=>m.note==='n1'&&m.block==='b1'&&m.anchor===4&&Object.keys(m).length===3)(lumaTakeMessage({getAttribute:name=>name==='data-take'?JSON.stringify({note:'n1',block:'b1',anchor:4,more:1}):null}))", true)
    }

    // a message {note, block, anchor} of the right form sets the target once. A wrong form, a frame that is not the editor and the word setup do what they do today
    static func checkTake() {
        let note = UUID().uuidString.lowercased(), block = "block-" + UUID().uuidString
        let right: [String: Any] = ["note": note, "block": block, "anchor": 12]
        let asked = NoteAudio.setup(right, accepted: true)
        precondition(asked.open && asked.target == NoteTake.Target(note: note, block: block, anchor: 12))
        NoteTake.shared.target = asked.target
        precondition(NoteTake.shared.takeTarget() == asked.target && NoteTake.shared.takeTarget() == nil)
        let start = NoteAudio.setup(["note": note, "block": block, "anchor": NSNull()], accepted: true)
        precondition(start.open && start.target == NoteTake.Target(note: note, block: block, anchor: nil))

        // A wrong form opens nothing and sets nothing, as a message that is not the word setup does today.
        let wrong: [Any] = [
            ["note": note, "block": block], ["note": note, "block": block, "anchor": 1.5],
            ["note": note, "block": block, "anchor": -1], ["note": note, "block": block, "anchor": true],
            ["note": note, "block": block, "anchor": "3"], ["note": "", "block": block, "anchor": 1],
            ["note": note, "block": "a block", "anchor": 1], ["note": 7, "block": block, "anchor": 1],
            ["note": note, "block": block, "anchor": 1, "more": 1], [note, block, 1], "other", 7, NSNull()
        ]
        for body in wrong {
            let answer = NoteAudio.setup(body, accepted: true)
            precondition(!answer.open && answer.target == nil)
        }
        // A frame that is not the editor gets nothing, whatever it posts.
        for body in [right, "setup"] as [Any] {
            let answer = NoteAudio.setup(body, accepted: false)
            precondition(!answer.open && answer.target == nil)
        }
        // The word setup opens the setup of today, without a note. This is the switch at today.
        let word = NoteAudio.setup("setup", accepted: true)
        precondition(word.open && word.target == nil)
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
        func attachment(_ mime: String, _ size: Int) -> Bool {
            NoteAudio.attachmentResponse(URLResponse(url: blob, mimeType: mime, expectedContentLength: size, textEncodingName: nil))
        }
        precondition(attachment("application/octet-stream", 32 * 1024 * 1024))
        precondition(!attachment("application/octet-stream", 32 * 1024 * 1024 + 1))
        precondition(!attachment("application/octet-stream", 0))
        precondition(!attachment("text/html", 10))
        func diagram(_ name: String, _ mime: String, _ size: Int = 100, url: URL? = nil) -> Bool {
            DiagramExport.accepts(URLResponse(url: url ?? blob, mimeType: mime, expectedContentLength: size,
                                              textEncodingName: nil), name: name)
        }
        for stem in ["luma-diagram", "luma-workflow"] {
            precondition(diagram(stem + ".json", "application/json;charset=utf-8"))
            precondition(diagram(stem + ".png", "image/png", 32 * 1024 * 1024))
            precondition(!diagram(stem + ".png", "image/png", 32 * 1024 * 1024 + 1))
            precondition(!diagram(stem + ".json", "application/json", 1024 * 1024 + 1))
            precondition(!diagram(stem + ".json", "application/json", 0))
            precondition(!diagram(stem + ".png", "image/png", -1))
            precondition(!diagram(stem + ".png", "application/json"))
            precondition(!diagram(stem + ".json", "text/html"))
            precondition(!diagram(stem + ".png", "image/png", url: URL(string: "https://example.invalid/file")))
        }
        precondition(!diagram("other.png", "image/png"))
        precondition(!diagram("../luma-diagram.json", "application/json"))
        precondition(NoteAudio.attachmentName("My holiday 日本.mp4"))
        for value in ["", ".hidden", "../file", "a:b", "file\\name", "a\nname", "a\u{202e}name",
                      String(repeating: "x", count: 241)] {
            precondition(!NoteAudio.attachmentName(value))
        }
        let fm = FileManager.default, folder = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: folder) }
        let stem = "Luma-audio-2026-12-16T00-00-00-4b135acc1f99"
        precondition(NoteAudio.audioStem(stem + ".m4a", suffix: "m4a") == stem)
        for name in ["demo.m4a", "../" + stem + ".m4a", stem + ".mp4", "dangerous.app.m4a"] {
            precondition(NoteAudio.audioStem(name, suffix: "m4a").hasPrefix("Luma Audio "))
        }
        // FileManager.temporaryDirectory can start with the macOS /var
        // symlink. Production rejects linked paths, so use the real fixture.
        guard let resolved = realpath(folder.path, nil) else { preconditionFailure("Missing fixture") }
        defer { free(resolved) }
        let home = URL(fileURLWithPath: String(cString: resolved), isDirectory: true)
        let pending = try RecordingDestination(stem: stem, suffix: "m4a", home: home)
        try Data("example".utf8).write(to: pending.writerURL)
        precondition((try? pending.finish(expectedBytes: 8)) == nil)
        let url = try pending.finish(expectedBytes: 7)
        precondition(url.lastPathComponent == stem + ".m4a")
        precondition(!NoteAudio.transcriptFile(url))
        for suffix in ["txt", "vtt", "SRT", "json", "csv", "md", "MARKDOWN", "html"] {
            let target = folder.appendingPathComponent("transcript." + suffix)
            try Data("Test".utf8).write(to: target)
            precondition(NoteAudio.transcriptFile(target) == ["txt", "vtt", "SRT", "json"].contains(suffix))
            precondition(NoteAudio.textFile(target) == ["txt", "csv", "md", "MARKDOWN"].contains(suffix))
        }
        let insert = folder.appendingPathComponent("note.txt")
        for content in [Data(), Data([255]), Data([97, 0, 98]), Data(" \n\r\t".utf8), Data(repeating: 65, count: 20_001)] {
            try content.write(to: insert)
            precondition(!NoteAudio.textFile(insert))
        }
        for content in [Data("\u{FEFF}東京\tNote\r\nNext".utf8), Data(repeating: 65, count: 20_000)] {
            try content.write(to: insert)
            precondition(NoteAudio.textFile(insert))
        }
        let alias = folder.appendingPathComponent("copy.txt")
        try fm.linkItem(at: insert, to: alias)
        precondition(!NoteAudio.textFile(alias))
        let large = folder.appendingPathComponent("large.json")
        try Data(count: 2 * 1024 * 1024).write(to: large)
        precondition(NoteAudio.transcriptFile(large))
        try Data(count: 2 * 1024 * 1024 + 1).write(to: large)
        precondition(!NoteAudio.transcriptFile(large))
        let symlink = folder.appendingPathComponent("link.txt")
        try fm.createSymbolicLink(at: symlink, withDestinationURL: folder.appendingPathComponent("transcript.txt"))
        precondition(!NoteAudio.transcriptFile(symlink))
        precondition(!NoteAudio.textFile(symlink))
        let video = folder.appendingPathComponent("Demo.mp4")
        precondition(NoteAudio.freshDestination(video))
        try Data().write(to: video)
        precondition(!NoteAudio.freshDestination(video))
        precondition(!NoteAudio.attachmentFiles([video]))
        let stream = try FileHandle(forWritingTo: video)
        try stream.truncate(atOffset: 32 * 1024 * 1024)
        precondition(NoteAudio.attachmentFiles([video, large]))
        precondition(!NoteAudio.attachmentFiles([]))
        precondition(!NoteAudio.attachmentFiles([video, alias]))
        precondition(!NoteAudio.attachmentFiles([video, symlink]))
        precondition(!NoteAudio.attachmentFiles([folder]))
        precondition(!NoteAudio.attachmentFiles(Array(repeating: video, count: 11)))
        try stream.truncate(atOffset: 32 * 1024 * 1024 + 1)
        try stream.close()
        precondition(!NoteAudio.attachmentFiles([video]))
        precondition(!NoteAudio.textFile(URL(string: "https://example.invalid/f.txt")!))
        precondition(!NoteAudio.transcriptFile(URL(string: "https://example.invalid/f.txt")!))
    }
}
