import AppKit
import Foundation

/// Exercises AppKit serialization on an isolated, uniquely named pasteboard.
/// No network client, keyboard hooks or clipboard watcher are started.
@main @MainActor
struct MediaTests {
    static func main() async throws {
        let home=LocalServer.origin
        let page=home.appendingPathComponent("linked/clipboard")
        let frame=home.appendingPathComponent("linked")
        let alternate=URL(string:"http://127.0.0.1:9044/linked")!
        let id=UUID().uuidString.lowercased(), key=UUID().uuidString.lowercased()
        let prefs:[String:Any]=["id":id,"key":key,"auto":true,"autoMedia":false]
        let linked:[String:Any]=["enabled":false,"media":false,"linked":prefs]
        let direct:[String:Any]=["enabled":true,"media":true]
        let policy=ClipboardCapture(frame:frame,page:page,body:linked)!
        precondition(policy.text && !policy.media && policy.pair?.id==id && policy.pair?.key==key)
        precondition(policy.matches(frame) && policy.matches(page))
        precondition(!policy.matches(home) && !policy.matches(alternate) && !policy.matches(nil))
        precondition(ClipboardCapture(frame:home,page:home,body:direct)?.matches(frame)==false)
        precondition(ClipboardCapture(frame:frame,page:page,body:direct)==nil)
        precondition(ClipboardCapture(frame:home,page:page,body:linked)==nil)
        precondition(ClipboardCapture(frame:home,page:home,body:linked)==nil)
        precondition(ClipboardCapture(frame:alternate,page:page,body:linked)==nil)
        precondition(ClipboardCapture(frame:frame,page:page,body:["enabled":false,"media":false,"linked":["id":id]])==nil)
        precondition(MediaBridge.validArtifact("Report.md","Hello"))
        precondition(MediaBridge.validArtifact("résumé.txt",String(repeating:"a",count:65536)))
        for bad in ["bad.sh","../secret.txt","x\n.txt","file.txt\n",".env","a:bad.md","bad\\name.csv"] {
            precondition(!MediaBridge.validArtifact(bad,"test"))
        }
        precondition(!MediaBridge.validArtifact("out.txt",String(repeating:"🪐",count:20000)))
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let bridge = MediaBridge()
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("LumaMediaTests-\(UUID().uuidString)",isDirectory:true)
        try fm.createDirectory(at:root,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        defer { try? fm.removeItem(at:root) }
        let cache = root.appendingPathComponent("clipboard",isDirectory:true)

        func capture(automatic:Bool = false) async throws -> [MediaBridge.Payload] {
            var items:[MediaBridge.Payload] = []
            try await bridge.capture(automatic:automatic,from:board) { items.append($0) }
            return items
        }
        func expectNoUpload(line: UInt = #line) async {
            var uploaded = false
            do {
                try await bridge.capture(automatic:true,from:board) { _ in uploaded=true }
            } catch { /* Rejection is a valid outcome for excluded content. */ }
            precondition(!uploaded,"An excluded pasteboard item was sent for upload.",line:line)
        }
        func setFile(_ url:URL) {
            board.clearContents()
            precondition(board.writeObjects([url as NSURL]))
        }
        func restoredURL() -> URL {
            guard let urls = board.readObjects(forClasses:[NSURL.self],
                       options:[.urlReadingFileURLsOnly:true]) as? [URL], urls.count == 1 else {
                fatalError("Expected exactly one pasteable file URL.")
            }
            precondition(board.string(forType:MediaBridge.marker) == "1")
            precondition(urls[0].deletingLastPathComponent().deletingLastPathComponent().standardizedFileURL
                         == cache.standardizedFileURL)
            return urls[0]
        }
        func checkImage(_ data:Data) {
            guard let bitmap=NSBitmapImageRep(data:data) else { fatalError("Invalid raster image.") }
            precondition(bitmap.pixelsWide==4 && bitmap.pixelsHigh==3)
            var channels = Array(repeating:0,count:bitmap.samplesPerPixel)
            bitmap.getPixel(&channels,atX:0,y:0)
            precondition(channels.count >= 3 && channels[0] > 225 && channels[2] < 25)
        }

        // Simulate what macOS publishes for a copy from another Apple device.
        // All reads and writes use the unique board created above.
        let both = ClipboardCapture(frame: home, page: home, body: direct)!
        let images = ClipboardCapture(frame: home, page: home, body: ["enabled":false,"media":true])!
        func incoming(_ text: String? = nil, data: Data? = nil, type: NSPasteboard.PasteboardType = .png,
                      marker: String? = nil, source: String? = nil) {
            let item = NSPasteboardItem()
            precondition(item.setString("1", forType: ClipboardFilter.universal))
            if let text { precondition(item.setString(text, forType: .string)) }
            if let data { precondition(item.setData(data, forType: type)) }
            if let marker { precondition(item.setString("1", forType: .init(marker))) }
            if let source { precondition(item.setString(source, forType: .init("org.nspasteboard.source"))) }
            board.clearContents()
            precondition(board.writeObjects([item]))
        }
        func observe(_ capture: ClipboardCapture, _ owner: String = "com.apple.TextEdit") -> ClipboardObservation.Sample {
            ClipboardObservation.sample(board, change: board.changeCount, owner: owner, policy: capture)
        }
        incoming()
        precondition(observe(both) == .waiting)
        incoming("Lunch on Friday 🍊")
        let received = ClipboardObservation.Sample.text("Lunch on Friday 🍊")
        precondition(observe(both) == received && observe(policy) == received)
        precondition(observe(images) != received)
        precondition(observe(both, "com.apple.Passwords") == .skip)
        incoming("123456")
        precondition(observe(both) == .skip)
        incoming("No upload", source: "com.agilebits.onepassword")
        precondition(observe(both) == .skip)
        for name in ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType",
                     "org.nspasteboard.AutoGeneratedType", MediaBridge.marker.rawValue] {
            incoming("No upload", marker: name)
            precondition(observe(both) == .skip)
        }
        var watcher = ClipboardObservation(startingAt: 4)
        precondition(watcher.poll(change: 4) { fatalError("Read pre-existing content") } == .skip)
        precondition(watcher.poll(change: 5) { .waiting } == .waiting)
        precondition(watcher.poll(change: 5) { received } == received)
        precondition(watcher.poll(change: 5) { fatalError("Duplicated a remote copy") } == .skip)
        for _ in 0..<6 { precondition(watcher.poll(change: 6) { .waiting } == .waiting) }
        precondition(watcher.poll(change: 6) { fatalError("Unbounded retry") } == .skip)
        precondition(watcher.poll(change: 7) { .waiting } == .waiting)
        precondition(watcher.poll(change: 8) { .skip } == .skip)
        precondition(watcher.poll(change: 8) { fatalError("Retried private item") } == .skip)
        precondition(watcher.poll(change: 9) { received } == received)

        let image = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:4,pixelsHigh:3,
            bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,
            bytesPerRow:0,bitsPerPixel:0)!
        for x in 0..<4 {
            for y in 0..<3 {
                var rgba=x==0 ? [255,0,0,255] : [0,0,255,255]
                image.setPixel(&rgba,atX:x,y:y)
            }
        }
        let png=image.representation(using:.png,properties:[:])!
        let tiff=image.representation(using:.tiff,properties:[:])!
        incoming("Ignore image caption", data: png)
        precondition(observe(policy) == .skip && observe(images) == .media)
        let synced = try await capture(automatic: true)
        precondition(synced.count == 1 && synced[0].data == png && synced[0].mime == "image/png")
        incoming(data: png, source: "com.apple.Passwords")
        await expectNoUpload()
        incoming(data: png, marker: "org.nspasteboard.ConcealedType")
        await expectNoUpload()
        let jpg = image.representation(using: .jpeg, properties: [:])!
        incoming(data: jpg, type: .init("public.jpeg"))
        precondition(observe(both) == .media)
        let imported = try await capture(automatic: true)
        precondition(imported.count == 1 && imported[0].data == jpg && imported[0].mime == "image/jpeg")
        incoming(data: png, type: .init("public.jpeg"))
        await expectNoUpload()
        board.clearContents()
        precondition(board.setData(png,forType:.png))
        let pngParts=try await capture()
        precondition(pngParts.count==1 && pngParts[0].mime=="image/png")
        precondition(pngParts[0].name.hasSuffix(".png") && pngParts[0].data==png)
        board.clearContents()
        precondition(board.setData(tiff,forType:.tiff))
        let tiffParts=try await capture(automatic:true)
        precondition(tiffParts.count==1 && tiffParts[0].mime=="image/png")
        checkImage(tiffParts[0].data)

        try bridge.restore(png,name:"Sample.png",mime:"image/png",asFile:false,to:board,cache:cache)
        precondition(board.data(forType:.png)==png)
        checkImage(board.data(forType:.tiff)!)
        precondition(board.string(forType:MediaBridge.marker)=="1")
        precondition(board.types?.contains(.fileURL)==false)
        await expectNoUpload()
        let privateImage=NSPasteboardItem()
        privateImage.setData(png,forType:.png)
        privateImage.setString("1",forType:NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
        board.clearContents()
        precondition(board.writeObjects([privateImage]))
        await expectNoUpload()

        let file = root.appendingPathComponent("Café sample.txt")
        let bytes = Data("A small, local example ☀️\n".utf8)
        try bytes.write(to:file)
        incoming(data: Data(file.absoluteString.utf8), type: .fileURL)
        precondition(observe(both) == .skip)
        await expectNoUpload()
        print("Passed Universal Clipboard text, images, bounded retries, permission scopes and private-source exclusions.")
        setFile(file)
        let attachments=try await capture()
        precondition(attachments.count==1 && attachments[0].mime=="text/plain")
        precondition(attachments[0].name==file.lastPathComponent && attachments[0].data==bytes)
        try bridge.restore(bytes,name:file.lastPathComponent,mime:"text/plain",asFile:false,to:board,cache:cache)
        let restored=restoredURL()
        let restoredBytes=try Data(contentsOf:restored)
        let mode = try fm.attributesOfItem(atPath:restored.path)[.posixPermissions] as? NSNumber
        precondition(restored != file && restored.lastPathComponent==file.lastPathComponent)
        precondition(restoredBytes==bytes && mode?.intValue==0o600)
        await expectNoUpload()

        try bridge.restore(png,name:"Example.png",mime:"image/png",asFile:true,to:board,cache:cache)
        let imageFile=restoredURL()
        let imageFileBytes=try Data(contentsOf:imageFile)
        precondition(imageFileBytes==png && imageFile.lastPathComponent=="Example.png")
        await expectNoUpload()
        let sequence=board.changeCount
        for name in ["../escape","/tmp/out","folder:item","folder\\item",".hidden",""] {
            do {
                try bridge.restore(bytes,name:name,mime:nil,asFile:true,to:board,cache:cache)
                fatalError("Invalid destination name accepted.")
            } catch { precondition(board.changeCount==sequence) }
        }

        let excluded=root.appendingPathComponent("Example.key")
        try bytes.write(to:excluded)
        setFile(excluded)
        await expectNoUpload()
        let link=root.appendingPathComponent("Link.txt")
        try fm.createSymbolicLink(at:link,withDestinationURL:file)
        setFile(link)
        await expectNoUpload()
        let empty=root.appendingPathComponent("Empty.txt")
        try Data().write(to:empty)
        setFile(empty)
        await expectNoUpload()
        print("Private pasteboard tests passed. PNG, TIFF, file URL, image-as-file, permissions, restore markers and exclusions verified.")
    }
}
