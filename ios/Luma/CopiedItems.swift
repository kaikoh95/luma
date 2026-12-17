import Observation
import UIKit
import UniformTypeIdentifiers

/// Follow one pairing's opt-ins. Remember only changeCount for this launch.
/// Never inspect the previous contents when enabling, relaunching or re-pairing.
@Observable @MainActor
final class CopiedItems {
    enum Kind: String { case text, files }
    private(set) var text = false
    private(set) var files = false
    private(set) var notice: String?
    private var device: String?
    @ObservationIgnored private var observed: Int?
    @ObservationIgnored private var transfer: Task<Void, Never>?
    private static var localChange: Int?
    private static let marker = "io.kaikoh.luma.local"

    static func copy(_ value: String) {
        let board = UIPasteboard.general
        board.setItems([["public.utf8-plain-text": value, marker: Data([1])]], options: [.localOnly: true])
        markLocal()
    }

    static func markLocal() { localChange = UIPasteboard.general.changeCount }

    private func key(_ device: String, _ kind: Kind) -> String { "copy.\(kind.rawValue).\(device)" }

    func configure(for id: String) {
        transfer?.cancel()
        transfer = nil
        device = id
        notice = nil
        text = UserDefaults.standard.bool(forKey: key(id, .text))
        files = UserDefaults.standard.bool(forKey: key(id, .files))
        observed = text || files ? UIPasteboard.general.changeCount : nil
    }

    func set(_ kind: Kind, _ enabled: Bool) {
        guard let device else { return }
        if enabled { UserDefaults.standard.set(true, forKey: key(device, kind)) }
        else { UserDefaults.standard.removeObject(forKey: key(device, kind)) }
        configure(for: device)
    }

    func disable() {
        if text { set(.text, false) }
        if files { set(.files, false) }
    }

    func forget() {
        disable()
        device = nil
        notice = nil
    }

    private static var active: Bool {
        UIApplication.shared.applicationState == .active && UIApplication.shared.isProtectedDataAvailable
    }

    private func denied() {
        disable()
        notice = "iOS didn’t provide the copied item. Sync is off. Use Paste or check Paste from Other Apps in Settings before enabling sync again."
    }

    func poll(hub: Hub, state: Snapshot) {
        guard state.me == device, state.clipSync == true, text || files, Self.active, transfer == nil else { return }
        let board = UIPasteboard.general
        let change = board.changeCount
        guard observed != change else { return }
        observed = change
        guard change != Self.localChange, files || (text && board.hasStrings) else { return }
        guard board.numberOfItems == 1 else {
            if board.numberOfItems == 0 && (board.hasStrings || board.hasImages) { denied() }
            return
        }
        let types = board.types
        guard !types.isEmpty else { denied(); return }
        guard CopiedItemPolicy.permits(types) else { return }
        let history = state.clips ?? []
        if CopiedItemPolicy.fileType(types) != nil {
            guard files else { return }
            let items = board.itemProviders
            guard items.count == 1, let provider = items.first else { denied(); return }
            let identifiers = provider.registeredTypeIdentifiers
            guard board.changeCount == change, CopiedItemPolicy.permits(identifiers),
                  let type = CopiedItemPolicy.fileType(identifiers),
                  (type != .data || provider.suggestedName?.isEmpty == false),
                  CopiedItemPolicy.permitsName(provider.suggestedName) else { return }
            transfer = Task { [weak self] in
                guard let self, !Task.isCancelled else { return }
                defer { if !Task.isCancelled { self.transfer = nil } }
                do {
                    let file = try await Self.read(provider, type: type)
                    guard !Task.isCancelled, Self.active, board.changeCount == change else { return }
                    let digest = await Task.detached { file.fingerprint }.value
                    guard !Task.isCancelled, Self.active, board.changeCount == change,
                          !history.contains(where: { $0.fingerprint == digest }) else { return }
                    _ = try await hub.upload(file)
                    if !Task.isCancelled { self.notice = nil }
                } catch is PasteDenied {
                    if !Task.isCancelled { self.denied() }
                } catch {
                    if !Task.isCancelled { self.notice = "Couldn’t sync that file. Try sharing it manually." }
                }
            }
        } else {
            guard text, !types.contains(UTType.fileURL.identifier), board.hasStrings else { return }
            guard let value = board.string else { denied(); return }
            guard board.changeCount == change, Self.active, CopiedItemPolicy.permitsText(value),
                  !history.contains(where: { $0.isText && $0.text == value }) else { return }
            transfer = Task { [weak self] in
                guard let self, !Task.isCancelled else { return }
                defer { if !Task.isCancelled { self.transfer = nil } }
                guard Self.active else { return }
                do {
                    try await hub.clipboard(.share(value))
                    if !Task.isCancelled { self.notice = nil }
                } catch {
                    if !Task.isCancelled { self.notice = "Couldn’t sync that text. Try sharing it manually." }
                }
            }
        }
    }

    private struct PasteDenied: Error {}

    static func read(_ provider: NSItemProvider, type: UTType) async throws -> Attachment {
        let ext = type.preferredFilenameExtension ?? "bin"
        let name = provider.suggestedName.flatMap { $0.isEmpty ? nil : $0 } ?? "Pasted item"
        let filename = (name as NSString).pathExtension.isEmpty ? "\(name).\(ext)" : name
        return try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                // The temporary copy belongs to iOS only for this callback.
                guard let url, url.isFileURL else { continuation.resume(throwing: PasteDenied()); return }
                continuation.resume(with: Result { try Attachment.read(url, name: filename) })
            }
        }
    }
}
