import SwiftUI

enum AccountPage: Hashable {
    case directory
    case grants(String)
}

enum Capability {
    static func title(_ value: String) -> String {
        switch value {
        case "note": "Save notes"
        case "timer": "Set timers"
        case "open_url": "Open HTTPS links"
        case "maps": "Search Maps"
        case "clipboard": "Write to clipboard"
        case "reminder": "Add reminders"
        case "ask_ai": "On-device AI"
        case "launch": "Open apps"
        case "browse": "Open in browser"
        case "volume": "Adjust volume"
        case "window": "Arrange windows"
        case "shortcut": "Run shortcuts"
        default: value.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    static func symbol(_ value: String) -> String {
        switch value {
        case "note": "note.text"
        case "timer": "timer"
        case "open_url": "link"
        case "maps": "map"
        case "clipboard": "clipboard"
        case "reminder": "list.bullet"
        case "ask_ai": "sparkles"
        case "launch": "app"
        case "browse": "globe"
        case "volume": "speaker.wave.2"
        case "window": "macwindow"
        case "shortcut": "square.stack.3d.up"
        default: "checkmark.circle"
        }
    }
}

private struct AccountBadge: View {
    let account: Account
    var body: some View {
        HStack(spacing: 12) {
            Text(String(account.name.prefix(1)).uppercased())
                .font(.title2.bold()).foregroundStyle(Color.lagoon)
                .frame(width: 46, height: 46).background(Color.foam, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: account.name).font(.headline)
                Text(account.role == "owner" ? "Coordinator owner" : "Member")
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
        }
    }
}

struct AccountDirectory: View {
    let workspace: Workspace

    var body: some View {
        ScrollView {
            if let state = workspace.snapshot, let mine = state.account {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 16) {
                        HStack {
                            AccountBadge(account: mine)
                            Spacer()
                            Text("You").font(.caption.bold()).foregroundStyle(Color.lagoon)
                                .padding(.horizontal, 12).padding(.vertical, 6).background(Color.foam, in: Capsule())
                        }
                        Divider()
                        if let device = state.devices.first(where: { $0.id == state.me }) {
                            Label(device.name, systemImage: "iphone").font(.subheadline.weight(.medium))
                        }
                        Text("Your invitation connects this iPhone to this account. The coordinator owner manages accounts.")
                            .font(.footnote).foregroundStyle(Color.muted)
                    }.card()
                    Text("Share this iPhone").font(.title3.bold())
                    Text("Choose which actions another account can request. You’ll review each request here. Clipboard history stays within your account.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                    let others = state.accounts?.filter { $0.id != mine.id } ?? []
                    if others.isEmpty {
                        Label("The coordinator owner can add another account.", systemImage: "person.badge.plus")
                            .font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).card()
                    }
                    ForEach(others) { account in
                        NavigationLink(value: AccountPage.grants(account.id)) {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack {
                                    AccountBadge(account: account)
                                    Spacer()
                                    Image(systemName: "chevron.right").font(.subheadline).foregroundStyle(Color.muted)
                                }
                                let allowed = state.grant(to: account.id)
                                Text(allowed.isEmpty ? "No access" : allowed.sorted().map(Capability.title).joined(separator: " · "))
                                    .font(.footnote).foregroundStyle(allowed.isEmpty ? Color.muted : Color.lagoon)
                            }.multilineTextAlignment(.leading).card()
                        }.buttonStyle(.plain)
                    }
                    if !workspace.online { Text("Reconnect to change access.").font(.footnote) }
                }.padding(20)
            } else {
                ContentUnavailableView("Account unavailable", systemImage: "person.crop.circle",
                                       description: Text("Connect to your coordinator to see sharing details."))
            }
        }
        .background(Color.canvas).navigationTitle("Account & sharing")
        .refreshable { await workspace.refresh() }
    }
}

struct SharePermissions: View {
    let workspace: Workspace
    let accountID: String
    @Environment(\.dismiss) private var dismiss
    @State private var baseline: Set<String>?
    @State private var draft = Set<String>()
    @State private var confirm = false
    @State private var revoke = false
    private var live: Set<String> { workspace.snapshot?.grant(to: accountID) ?? [] }
    private var stale: Bool { baseline != live }
    private var busy: Bool { !workspace.online || workspace.working || stale }

    var body: some View {
        ScrollView {
            if let state = workspace.snapshot, let account = state.accounts?.first(where: { $0.id == accountID }),
               let phone = state.devices.first(where: { $0.id == state.me }) {
                VStack(alignment: .leading, spacing: 18) {
                    AccountBadge(account: account)
                    Text("Allow requests on this iPhone").font(.headline)
                    VStack(spacing: 6) {
                        let actions = Command.shareable.filter { phone.capabilities.contains($0) }
                        ForEach(actions, id: \.self) { action in
                            Toggle(isOn: Binding(get: { draft.contains(action) }, set: { value in
                                if value { draft.insert(action) } else { draft.remove(action) }
                            })) {
                                Label(Capability.title(action), systemImage: Capability.symbol(action))
                            }.frame(minHeight: 46)
                            if action != actions.last { Divider() }
                        }
                    }.card().disabled(busy)
                    Text("Every device on this account can send the selected requests. Luma shows who asked and waits for your approval.")
                        .font(.footnote).foregroundStyle(Color.muted)
                    if stale {
                        Button("Access changed elsewhere. Reload") { reload() }
                    } else if !workspace.online {
                        Label("Reconnect to change access.", systemImage: "wifi.exclamationmark").font(.footnote)
                    }
                    Button {
                        revoke = false
                        confirm = true
                    } label: {
                        Text("Save access").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(busy || draft.isEmpty || draft == live)
                    if !live.isEmpty {
                        Button("Revoke access", role: .destructive) {
                            revoke = true
                            confirm = true
                        }.frame(maxWidth: .infinity, minHeight: 44).disabled(busy)
                    }
                }
                .padding(20)
                .confirmationDialog(revoke ? "Revoke access for \(account.name)?" : "Share this iPhone with \(account.name)?",
                                    isPresented: $confirm, titleVisibility: .visible) {
                    Button(revoke ? "Revoke access" : "Save access", role: revoke ? .destructive : nil) {
                        guard !busy else { return }
                        let actions = revoke ? Set<String>() : draft
                        Task {
                            if await workspace.updateShare(accountID: accountID, capabilities: actions) { dismiss() }
                        }
                    }
                } message: {
                    Text(revoke ? "This account will lose access to this iPhone. Completed actions remain."
                                : draft.sorted().map(Capability.title).joined(separator: " · "))
                }
            } else {
                ContentUnavailableView("Account unavailable", systemImage: "person.crop.circle.badge.questionmark")
            }
        }
        .background(Color.canvas).navigationTitle("Share this iPhone")
        .onAppear { reload() }
        .onChange(of: live) { previous, current in
            if draft == previous { baseline = current; draft = current }
        }
    }

    private func reload() {
        baseline = live
        draft = live
    }
}
