import CoreTransferable
import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

extension Attachment: Transferable {
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { try Self.read($0.file) }
        FileRepresentation(importedContentType: .movie) { try Self.read($0.file) }
    }

    var contentType: UTType {
        if mime != "application/octet-stream", let identified = UTType(mimeType: mime) { return identified }
        return UTType(filenameExtension: (name as NSString).pathExtension) ?? .data
    }

    /// Decode only a small thumbnail of the first frame of a recognized raster image.
    func thumbnail() throws -> CGImage {
        let unavailable = LumaError("This image can’t be previewed. You can still save the file.")
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let rawType = CGImageSourceGetType(source),
              ["public.png", "public.jpeg", "public.heic", "public.heif", "com.compuserve.gif", "org.webmproject.webp"]
                .contains(rawType as String),
              let meta = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = meta[kCGImagePropertyPixelWidth] as? Int,
              let height = meta[kCGImagePropertyPixelHeight] as? Int,
              (1...16_384).contains(width), (1...16_384).contains(height), width * height <= 50_000_000 else {
            throw unavailable
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 600,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw unavailable
        }
        return thumbnail
    }

    @MainActor func copy() {
        let provider = NSItemProvider()
        provider.suggestedName = name
        provider.registerDataRepresentation(forTypeIdentifier: contentType.identifier, visibility: .all) { complete in
            Task { @MainActor in complete(data, nil) }
            return nil
        }
        UIPasteboard.general.setItemProviders([provider], localOnly: true, expirationDate: nil)
    }
}

/// Only the share sheet needs an on-disk file. Never materialize an attachment on polling.
final class ClipExport: Identifiable, Sendable {
    static let root = FileManager.default.temporaryDirectory.appending(path: "LumaExports", directoryHint: .isDirectory)
    let id = UUID()
    let url: URL
    private let directory: URL

    static func clearStaleFiles() {
        try? FileManager.default.removeItem(at: root)
    }

    init(_ file: Attachment) throws {
        directory = Self.root.appending(path: id.uuidString, directoryHint: .isDirectory)
        url = directory.appending(component: file.name, directoryHint: .notDirectory)
        guard url.standardizedFileURL.deletingLastPathComponent().path == directory.path else {
            throw LumaError("Invalid attachment name.")
        }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                               attributes: [.protectionKey: FileProtectionType.complete,
                                                            .posixPermissions: 0o700])
        do { try file.data.write(to: url, options: [.atomic, .completeFileProtection]) }
        catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    func remove() { try? FileManager.default.removeItem(at: directory) }
    deinit { remove() }
}

private struct ExportSheet: UIViewControllerRepresentable {
    let file: ClipExport
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in file.remove() }
        return controller
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

private struct AttachmentLabel: View {
    let name: String
    let size: Int
    let kind: String

    private var icon: String {
        switch kind {
        case "image": "photo"
        case "audio": "waveform"
        case "video": "film"
        default: "doc"
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(Color.lagoon).font(.title3)
                .frame(width: 44, height: 44).background(Color.foam, in: RoundedRectangle(cornerRadius: 14))
            VStack(alignment: .leading, spacing: 5) {
                Text(verbatim: name).font(.subheadline.weight(.semibold)).lineLimit(3)
                Text(kind.capitalized + " · " + ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file))
                    .font(.footnote).foregroundStyle(Color.muted)
            }
            Spacer()
        }
    }
}

private struct PreviewImage: View {
    let image: CGImage
    var body: some View {
        Image(decorative: image, scale: 1)
            .resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: 180)
            .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

struct AttachmentComposer: View {
    let workspace: Workspace
    @State private var photo: PhotosPickerItem?
    @State private var importing = false
    @State private var working = false
    @State private var file: Attachment?
    @State private var preview: CGImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let file {
                if let preview { PreviewImage(image: preview) }
                AttachmentLabel(name: file.name, size: file.data.count,
                                kind: file.mime.contains("/") ? mediaKind(file.mime) : "file")
                HStack {
                    Button("Remove") { self.file = nil; preview = nil }
                    Spacer()
                    Button {
                        Task {
                            if await workspace.upload(file) { self.file = nil; preview = nil }
                        }
                    } label: {
                        Label("Share file", systemImage: "arrow.up")
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                        .disabled(workspace.working || !workspace.online)
                }
            } else {
                HStack(spacing: 18) {
                    PhotosPicker(selection: $photo, matching: .any(of: [.images,.videos]),
                                 preferredItemEncoding: .current) {
                        Label("Photos", systemImage: "photo.on.rectangle")
                    }
                    Button { importing = true } label: { Label("Files", systemImage: "folder") }
                    Spacer()
                }.font(.subheadline.weight(.medium)).frame(minHeight: 36)
                HStack {
                    PasteButton(supportedContentTypes: [.image]) { providers in
                        if let provider = providers.first { importImage(provider) }
                    }.buttonBorderShape(.capsule)
                    Text("Paste an image").font(.subheadline).foregroundStyle(Color.muted)
                }
            }
            if working || workspace.working { ProgressView().frame(maxWidth: .infinity) }
            Text("One file up to 32 MiB. Original files may include location and other metadata.")
                .font(.footnote).foregroundStyle(Color.muted)
        }
        .disabled(working || workspace.working)
        .fileImporter(isPresented: $importing, allowedContentTypes: [.data]) { result in
            guard case .success(let url) = result else {
                if case .failure(let error) = result { workspace.issue = error.localizedDescription }
                return
            }
            working = true
            Task {
                let loaded = await Task.detached {
                    let access = url.startAccessingSecurityScopedResource()
                    defer { if access { url.stopAccessingSecurityScopedResource() } }
                    return try Attachment.read(url)
                }.result
                await prepare(loaded)
            }
        }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            working = true
            Task {
                do {
                    guard let file = try await item.loadTransferable(type: Attachment.self) else {
                        throw LumaError("Choose a photo or video available on this iPhone.")
                    }
                    await prepare(.success(file))
                } catch { await prepare(.failure(error)) }
                photo = nil
            }
        }
    }

    private func mediaKind(_ mime: String) -> String {
        let kind = String(mime.prefix(while: { $0 != "/" }))
        return ["image","audio","video"].contains(kind) ? kind : "file"
    }

    private func importImage(_ provider: NSItemProvider) {
        guard let type = provider.registeredTypeIdentifiers.first(where: {
            UTType($0)?.conforms(to: .image) == true
        }) else { workspace.issue = "Paste an image from the clipboard."; return }
        working = true
        provider.loadFileRepresentation(forTypeIdentifier: type) { url, error in
            // The provider owns the URL only for the duration of this callback.
            let result = Result<Attachment, Error> {
                guard let url else { throw error ?? LumaError("Couldn’t read this image.") }
                let ext = UTType(type)?.preferredFilenameExtension ?? "png"
                return try Attachment.read(url, name: "Pasted image." + ext)
            }
            Task { @MainActor in await prepare(result) }
        }
    }

    private func prepare(_ result: Result<Attachment, Error>) async {
        defer { working = false }
        do {
            let selected = try result.get()
            preview = await Task.detached { try? selected.thumbnail() }.value
            file = selected
        } catch { workspace.issue = error.localizedDescription }
    }
}

struct AttachmentRow: View {
    let workspace: Workspace
    let clip: Clip
    let delete: () -> Void
    @State private var preview: CGImage?
    @State private var export: ClipExport?
    @State private var loading = false
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let preview { PreviewImage(image: preview) }
            AttachmentLabel(name: clip.name ?? clip.text, size: clip.size ?? 0, kind: clip.kind ?? "file")
            HStack {
                Button {
                    fetch(.copy)
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                }
                Spacer()
                if loading { ProgressView() }
                if clip.kind == "image" && preview == nil {
                    Button { fetch(.preview) } label: { Label("Preview image", systemImage: "eye").labelStyle(.iconOnly) }
                }
                Button { fetch(.export) } label: {
                    Label("Save or share file", systemImage: "square.and.arrow.up").labelStyle(.iconOnly)
                }
                Button(role: .destructive, action: delete) {
                    Label("Delete", systemImage: "trash").labelStyle(.iconOnly)
                }
            }
            .buttonStyle(.bordered).buttonBorderShape(.capsule)
            .disabled(loading || workspace.working || !workspace.online)
        }
        .sheet(item: $export) { file in ExportSheet(file: file) }
        .task(id: copied) {
            if copied {
                do { try await Task.sleep(for: .seconds(2)); copied = false } catch {}
            }
        }
    }

    private enum Destination { case copy, preview, export }
    private func fetch(_ destination: Destination) {
        loading = true
        Task {
            defer { loading = false }
            guard let file = await workspace.download(clip) else { return }
            do {
                switch destination {
                case .copy:
                    file.copy()
                    copied = true
                case .preview:
                    preview = try await Task.detached { try file.thumbnail() }.value
                case .export:
                    export = try await Task.detached { try ClipExport(file) }.value
                }
            } catch { workspace.issue = error.localizedDescription }
        }
    }
}
