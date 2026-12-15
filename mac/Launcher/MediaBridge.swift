import AppKit
import WebKit
import UniformTypeIdentifiers
import ImageIO

/// Only accepts clipboard and explicit file export operations from the local dashboard. A web page can never
/// supply a source or destination filesystem path.
@MainActor final class MediaBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var hub: Hub?
    var linkedPair: ClipboardCapture.Pair?
    static let marker = NSPasteboard.PasteboardType("local.luma.restored")
    private static let encodedImages: [UTType] = [.jpeg, .heic, .gif, .webP]
    static func hasMedia(_ types: [NSPasteboard.PasteboardType]) -> Bool {
        types.contains(.fileURL) || types.contains(.png) || types.contains(.tiff) ||
            encodedImages.contains { types.contains(NSPasteboard.PasteboardType($0.identifier)) }
    }
    static let limit = 32 * 1024 * 1024
    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
    private let client = URLSession(configuration:.ephemeral,delegate:NoRedirect(),delegateQueue:nil)
    private var copying = false
    private struct Issue: LocalizedError {
        let errorDescription: String?
        init(_ msg: String) { errorDescription = msg }
    }
    private struct Problem: Decodable { let error: String }
    struct Payload: Sendable { let name: String; let mime: String; let data: Data }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, LocalServer.owns(message.frameInfo.request.url),
              LocalServer.owns(message.webView?.url),
              LocalServer.linked(message.frameInfo.request.url) == LocalServer.linked(message.webView?.url),
              let args = message.body as? [String:String], let op = args["op"] else {
            replyHandler(nil,"Luma dashboard required."); return
        }
        let linked = LocalServer.linked(message.webView?.url)
        let clips = linked ? "linked/clips" : "clips"
        let pair = linked ? linkedPair : nil
        let samePage = { [weak self, weak view=message.webView] in
            LocalServer.owns(view?.url) && linked == LocalServer.linked(view?.url) &&
                (!linked || pair == self?.linkedPair)
        }
        Task { @MainActor in
            do {
                guard samePage() else { throw Issue("The clipboard destination changed.") }
                switch op {
                case "paste":
                    try await self.capture(automatic:false,from:.general){ item in
                        guard samePage() else { throw Issue("The clipboard destination changed.") }
                        _ = try await self.request(clips,payload:item,pair:pair)
                    }
                case "choose":
                    let panel = NSOpenPanel()
                    panel.canChooseDirectories = false
                    panel.allowsMultipleSelection = true
                    guard await panel.begin() == .OK else { replyHandler(false,nil); return }
                    for file in panel.urls {
                        let item = try await self.attachment(file)
                        guard samePage() else { throw Issue("The clipboard destination changed.") }
                        _ = try await self.request(clips,payload:item,pair:pair)
                    }
                case "saveArtifact":
                    guard let name=args["name"], let text=args["text"], Self.validArtifact(name,text) else {
                        throw Issue("Choose a Luma text file no larger than 64 KiB.")
                    }
                    let panel = NSSavePanel()
                    panel.nameFieldStringValue = name
                    guard await panel.begin() == .OK, let url=panel.url else {replyHandler(false,nil); return}
                    guard Self.validArtifact(url.lastPathComponent,text) else {throw Issue("Use a text, Markdown, JSON or CSV file extension.")}
                    try self.save(Data(text.utf8),to:url)
                case "copy", "save":
                    guard let id = args["id"], UUID(uuidString:id) != nil,
                          let name = args["name"], Self.validName(name) else {
                        throw Issue("Invalid attachment.")
                    }
                    let (data,response) = try await self.request(clips+"/"+id)
                    if op == "save" {
                        let panel = NSSavePanel()
                        panel.nameFieldStringValue = name
                        guard await panel.begin() == .OK, let url=panel.url else {replyHandler(false,nil); return}
                        try self.save(data,to:url)
                    } else {
                        let cache = FileManager.default.temporaryDirectory
                            .appendingPathComponent("Luma-Clipboard",isDirectory:true)
                        try self.restore(data,name:name,mime:response.mimeType,
                                         asFile:args["asFile"] == "true",to:.general,cache:cache)
                    }
                default: throw Issue("Unknown clipboard operation.")
                }
                replyHandler(true,nil)
            } catch { replyHandler(nil,error.localizedDescription) }
        }
    }

    private func request(_ path:String, payload:Payload?=nil, pair:ClipboardCapture.Pair?=nil,
                         automatic:Bool=false) async throws -> (Data, HTTPURLResponse) {
        guard let hub, hub.ready else {throw Issue("The Mac hub is unavailable.")}
        var request = hub.localRequest(path)
        if let pair {
            guard path == "linked/clips", pair == linkedPair else { throw Issue("The clipboard destination changed.") }
            request.setValue(pair.id,forHTTPHeaderField:"X-Luma-Linked-Device")
            if automatic { request.setValue(pair.key,forHTTPHeaderField:"X-Luma-Capture") }
        }
        if let item=payload {
            request.httpMethod = "POST"
            request.setValue(item.name.addingPercentEncoding(withAllowedCharacters:.alphanumerics),forHTTPHeaderField:"X-Luma-Filename")
            request.setValue(item.mime,forHTTPHeaderField:"Content-Type")
            request.httpBody = item.data
        }
        return try await transfer(request)
    }
    private func transfer(_ request:URLRequest) async throws -> (Data, HTTPURLResponse) {
        try Task.checkCancellation()
        guard LocalServer.owns(request.url) else { throw Issue("The Mac hub is unavailable.") }
        let (data,raw)=try await client.data(for:request)
        guard let http=raw as? HTTPURLResponse,http.url == request.url,
              http.statusCode==200, data.count<=Self.limit else {
            throw Issue((try? JSONDecoder().decode(Problem.self,from:data))?.error ?? "Couldn’t transfer this attachment.")
        }
        return (data,http)
    }
    private func attachment(_ url:URL) async throws -> Payload {
        let maxSize=Self.limit
        return try await Task.detached(priority:.userInitiated) { () -> Payload in
            let attrs=try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey])
            guard url.isFileURL, attrs.isRegularFile==true,attrs.isSymbolicLink != true,
                  let count=attrs.fileSize,count>0,count<=maxSize else {throw Issue("Choose a regular file up to 32 MiB.")}
            let data=try Data(contentsOf:url)
            guard data.count<=maxSize else {throw Issue("Choose a file up to 32 MiB.")}
            return Payload(name:url.lastPathComponent,mime:UTType(filenameExtension:url.pathExtension)?.preferredMIMEType ?? "application/octet-stream",data:data)
        }.value
    }
    func sendText(_ text:String,to pair:ClipboardCapture.Pair,valid:()->Bool) async throws {
        guard let hub, hub.ready, valid(), pair == linkedPair, ClipboardFilter.permitsText(text) else { return }
        var request = hub.localRequest("linked/clipboard")
        request.httpMethod = "POST"
        request.setValue("application/json",forHTTPHeaderField:"Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject:["automatic":["id":pair.id,"key":pair.key],"text":text])
        _ = try await transfer(request)
    }
    func captureAutomatic(_ policy:ClipboardCapture, valid:()->Bool) async throws {
        guard policy.media, valid(), policy.pair == linkedPair else { return }
        try await capture(automatic:true,from:.general) { item in
            guard valid(), policy.pair == self.linkedPair else { throw CancellationError() }
            _ = try await self.request(policy.pair == nil ? "clips" : "linked/clips",payload:item,pair:policy.pair,automatic:true)
        }
    }
    func capture(automatic:Bool, from board:NSPasteboard,
                 upload:(Payload) async throws -> Void) async throws {
        guard !copying else {throw Issue("A clipboard upload is already in progress.")}
        copying=true
        defer {copying=false}
        let change = board.changeCount
        let types=board.types ?? []
        guard ClipboardFilter.permitsTypes(types, files: true),
              let items = board.pasteboardItems, !items.isEmpty, items.count <= 10,
              items.allSatisfy({ ClipboardFilter.permitsItem($0, files: true) }),
              board.changeCount == change else {
            throw Issue("This clipboard item is private or already in Luma.")
        }
        if types.contains(.fileURL) {
            let files=board.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) as? [URL] ?? []
            guard board.changeCount == change, !files.isEmpty,files.count<=10 else {throw Issue("Copy up to ten files at a time.")}
            for file in files {
                if automatic {
                    let sensitive=["pem","p12","pfx","kdbx","key","mobileprovision","env","keystore","jks","ovpn"]
                    guard !file.pathComponents.contains(where:{$0.hasPrefix(".")}),
                          !sensitive.contains(file.pathExtension.lowercased()),
                          ClipboardFilter.permitsText(file.lastPathComponent) else {continue}
                }
                let item = try await attachment(file)
                try await upload(item)
            }
            return
        }
        // A phone may supply only a compressed raster. Keep its original bytes
        // instead of decoding to an unbounded bitmap on the main thread.
        if !types.contains(.png) {
            for format in Self.encodedImages {
                let type = NSPasteboard.PasteboardType(format.identifier)
                guard types.contains(type) else { continue }
                guard let data = board.data(forType: type), !data.isEmpty,
                      data.count <= Self.limit, let mime = format.preferredMIMEType,
                      let ext = format.preferredFilenameExtension,
                      let source = CGImageSourceCreateWithData(data as CFData, nil),
                      let detected = CGImageSourceGetType(source), detected as String == format.identifier,
                      board.changeCount == change else { throw Issue("Couldn’t read this clipboard image.") }
                let name = "Image \(Int(Date().timeIntervalSince1970)).\(ext)"
                try await upload(Payload(name: name, mime: mime, data: data))
                return
            }
        }
        let png:Data
        if types.contains(.png), let data=board.data(forType:.png) {png=data}
        else if types.contains(.tiff), let tiff=board.data(forType:.tiff), tiff.count<=Self.limit*4,
                let image=NSBitmapImageRep(data:tiff),let data=image.representation(using:.png,properties:[:]) {png=data}
        else {throw Issue("Copy a picture or a file first.")}
        guard board.changeCount == change,!png.isEmpty,png.count<=Self.limit else {throw Issue("Choose an image up to 32 MiB.")}
        try await upload(Payload(name:"Image \(Int(Date().timeIntervalSince1970)).png",mime:"image/png",data:png))
    }
    private func save(_ data:Data,to url:URL) throws {
        try data.write(to:url,options:.atomic)
        // Keep received files non-executable and subject to normal macOS download handling.
        let value="0081;"+String(Int(Date().timeIntervalSince1970),radix:16)+";Luma;"
        _ = value.withCString { setxattr(url.path,"com.apple.quarantine",$0,strlen($0),0,0) }
        try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:url.path)
    }
    static func validArtifact(_ name:String,_ text:String) -> Bool {
        validName(name) && name.utf8.count <= 96 && text.utf8.count <= 64 * 1024 &&
            !name.contains("..") && !text.utf8.contains(0) &&
            name.range(of:#"^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*\.(txt|md|csv|json)\z"#,
                       options:[.regularExpression,.caseInsensitive]) != nil
    }
    private static func validName(_ name:String) -> Bool {
        !name.isEmpty && !name.hasPrefix(".") && !name.contains("/") &&
            !name.contains(":") && !name.contains("\\")
    }
    func restore(_ data:Data,name:String,mime:String?,asFile:Bool,
                 to board:NSPasteboard,cache base:URL) throws {
        guard Self.validName(name) else { throw Issue("Invalid attachment.") }
        let item=NSPasteboardItem()
        if !asFile, let mime, mime.hasPrefix("image/"),
           let type=UTType(mimeType:mime),let source=CGImageSourceCreateWithData(data as CFData,nil),
           let props=CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
           let w=props[kCGImagePropertyPixelWidth] as? Double,let h=props[kCGImagePropertyPixelHeight] as? Double,
           w*h<=32_000_000 {
            item.setData(data,forType:NSPasteboard.PasteboardType(type.identifier))
            if let tiff=NSImage(data:data)?.tiffRepresentation {item.setData(tiff,forType:.tiff)}
        } else {
            let fm=FileManager.default
            if let old=try? fm.contentsOfDirectory(at:base,includingPropertiesForKeys:[.creationDateKey]){
                for candidate in old where UUID(uuidString:candidate.lastPathComponent) != nil {
                    if let date=try? candidate.resourceValues(forKeys:[.creationDateKey]).creationDate, date.timeIntervalSinceNow < -86400 {
                        try? fm.removeItem(at:candidate)
                    }
                }
            }
            let folder=base.appendingPathComponent(UUID().uuidString,isDirectory:true)
            try fm.createDirectory(at:folder,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            let url=folder.appendingPathComponent(name)
            try save(data,to:url)
            item.setString(url.absoluteString,forType:.fileURL)
        }
        item.setString("1",forType:Self.marker)
        board.clearContents()
        guard board.writeObjects([item]) else {throw Issue("Couldn’t update the clipboard.")}
    }
}
