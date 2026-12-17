import SwiftUI
import UIKit

struct ClipboardView: View {
    let workspace: Workspace
    @State private var draft = ""
    @State private var media = false
    @State private var deletion: Clip?
    @State private var copied: String?
    @Environment(\.scenePhase) private var phase

    private var enabled: Bool { workspace.snapshot?.clipSync == true }
    private var history: [Clip] { enabled ? workspace.snapshot?.clips ?? [] : [] }
    private var busy: Bool { workspace.working || !workspace.online }
    private var retention: String {
        switch workspace.snapshot?.clipRetentionDays {
        case 0: "History stays until deleted."
        case 1: "History is kept for 1 day."
        case let days?: "History is kept for \(days) days."
        case nil: "Your coordinator sets the retention period."
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 12) {
                    Toggle("Shared history", isOn: Binding(
                        get: { enabled },
                        set: { value in Task { await workspace.updateClipboard(.enabled(value)) } }
                    )).font(.headline).disabled(busy || !workspace.clipboardAvailable)
                    Text("Devices on your account with history enabled can see shared items. " + retention)
                        .font(.footnote).foregroundStyle(Color.muted)
                    if enabled {
                        Toggle("Sync copied text", isOn: Binding(
                            get: { workspace.copied.text }, set: { workspace.copied.set(.text, $0) }
                        )).disabled(!workspace.copied.text && busy)
                        if workspace.filesAvailable {
                            Toggle("Sync copied images and files", isOn: Binding(
                                get: { workspace.copied.files }, set: { workspace.copied.set(.files, $0) }
                            )).disabled(!workspace.copied.files && busy)
                        }
                        Text("When enabled, Luma shares new copies automatically while open, including the latest copy from other apps when you return. iOS may ask to allow pasting. Keep private items out of history.")
                            .font(.footnote).foregroundStyle(Color.muted)
                        if let notice = workspace.copied.notice { Text(notice).font(.footnote) }
                    }
                    if workspace.online && !workspace.clipboardAvailable {
                        Text("Update your coordinator to share clipboard history over Luma sync.").font(.footnote)
                    } else if !workspace.online {
                        Label("Reconnect to the coordinator to make changes.", systemImage: "wifi.exclamationmark")
                            .font(.footnote)
                    }
                }.card()
                if enabled {
                    VStack(alignment: .leading, spacing: 16) {
                        if workspace.filesAvailable {
                            Picker("Share", selection: $media) {
                                Text("Text").tag(false)
                                Text("Files & media").tag(true)
                            }.pickerStyle(.segmented).disabled(workspace.working)
                        }
                        if media && workspace.filesAvailable { AttachmentComposer(workspace: workspace) }
                        else { composer }
                    }.card()
                    Text("History").font(.headline)
                    if history.isEmpty {
                        Text("Shared text and files will appear here.").font(.subheadline).foregroundStyle(Color.muted)
                    }
                    LazyVStack(spacing: 14) {
                        ForEach(history) { clip in
                            VStack(alignment: .leading, spacing: 12) {
                                HStack {
                                    Text(workspace.label(clip.from)).fontWeight(.semibold)
                                    Spacer()
                                    if let date = try? Date(clip.createdAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
                                        Text(date, style: .relative)
                                    }
                                }.font(.caption).foregroundStyle(Color.muted)
                                if clip.isText {
                                    textActions(clip)
                                } else {
                                    AttachmentRow(workspace: workspace, clip: clip) { deletion = clip }
                                }
                            }.card()
                        }
                    }
                } else {
                    Label("Enable shared history to paste and review items or turn on automatic sync.",
                          systemImage: "hand.raised").font(.subheadline).foregroundStyle(Color.muted)
                }
            }.padding(20)
        }
        .background(Color.canvas)
        .navigationTitle("Clipboard")
        .privacySensitive()
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await workspace.refresh() }
        .onChange(of: enabled) { _, value in if !value { draft = ""; copied = nil; deletion = nil } }
        .onChange(of: phase) { _, value in if value != .active { copied = nil } }
        .task(id: copied) {
            guard copied != nil else { return }
            do { try await Task.sleep(for: .seconds(2)); copied = nil } catch {}
        }
        .alert("Delete from your account?", isPresented: Binding(
            get: { deletion != nil }, set: { if !$0 { deletion = nil } }
        ), presenting: deletion) { item in
            Button("Delete for my account", role: .destructive) {
                Task { await workspace.updateClipboard(.delete(item.id)) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("This removes the entry from history across your account. Existing copies stay on those devices.") }
    }

    @ViewBuilder
    private func textActions(_ clip: Clip) -> some View {
        Text(verbatim: clip.text).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        HStack {
            Button {
                CopiedItems.copy(clip.text)
                copied = clip.id
            } label: {
                Label(copied == clip.id ? "Copied" : "Copy", systemImage: copied == clip.id ? "checkmark" : "doc.on.doc")
            }
            Spacer()
            Button(role: .destructive) { deletion = clip } label: {
                Label("Delete", systemImage: "trash")
            }.disabled(busy)
        }.buttonStyle(.bordered).buttonBorderShape(.capsule)
        if workspace.canWrite {
            NavigationLink(value: GoalPage.new(clip.id)) {
                Label("Use in a writing brief", systemImage: "text.badge.plus")
                    .font(.subheadline.weight(.medium))
            }
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 14) {
            TextField("Paste or type plain text…", text: $draft, axis: .vertical)
                .lineLimit(2...6).autocorrectionDisabled()
            if draft.utf16.count > 1800 {
                Text("Shorten the text to 1,800 characters.").font(.footnote).foregroundStyle(Color.red)
            }
            HStack {
                PasteButton(payloadType: String.self) { items in
                    if let first = items.first { draft = first }
                }.buttonBorderShape(.capsule)
                Spacer()
                Button("Share") {
                    let text = draft
                    Task {
                        let sent = await workspace.updateClipboard(.share(text))
                        if sent, draft == text { draft = "" }
                    }
                }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(busy || draft.utf16.count > 1800 || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            Text("Share plain text with your account’s devices. Leave passwords and codes out.")
                .font(.footnote).foregroundStyle(Color.muted)
        }
    }
}
