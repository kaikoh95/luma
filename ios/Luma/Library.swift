import SwiftUI

struct NotesView: View {
    let workspace: Workspace
    var body: some View {
        List {
            ForEach(workspace.local.notes) { note in
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: note.text).textSelection(.enabled)
                    Text(note.timestamp.formatted(date: .abbreviated, time: .shortened))
                        .font(.caption).foregroundStyle(Color.muted)
                }.padding(.vertical, 6)
            }.onDelete(perform: workspace.removeNotes)
        }
        .scrollContentBackground(.hidden).background(Color.canvas)
        .overlay {
            if workspace.local.notes.isEmpty {
                ContentUnavailableView("No saved notes", systemImage: "note.text",
                                       description: Text("Send a note to this iPhone and approve it here."))
            }
        }
        .navigationTitle("iPhone notes")
        .toolbar { if !workspace.local.notes.isEmpty { EditButton() } }
    }
}

struct DevicesView: View {
    let workspace: Workspace
    @State private var address = ""
    @State private var confirming = false
    @State private var forgetOnly = false

    var body: some View {
        Form {
            if workspace.connection != nil {
                Section("Account & sharing") {
                    NavigationLink(value: AccountPage.directory) {
                        VStack(alignment: .leading, spacing: 5) {
                            Label(workspace.snapshot?.account?.name ?? "My account", systemImage: "person.crop.circle")
                                .font(.headline)
                            Text("Manage who can request actions on this iPhone")
                                .font(.footnote).foregroundStyle(Color.muted)
                        }
                    }
                }
                Section("Available devices") {
                    ForEach(workspace.snapshot?.devices ?? []) { device in
                        Button {
                            workspace.target = device.id
                        } label: {
                            HStack(spacing: 14) {
                                Image(systemName: device.symbol).frame(width: 25)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(device.shared == true ? workspace.label(device.id) : device.name).font(.headline)
                                    Text(device.capabilities.map(Capability.title).joined(separator: " · "))
                                        .font(.footnote).foregroundStyle(Color.muted)
                                    Text(device.online && workspace.online ? "Online" : "Offline")
                                        .font(.caption).foregroundStyle(device.online && workspace.online ? Color.lagoon : Color.muted)
                                }
                                Spacer()
                                if device.id == workspace.target { Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.lagoon) }
                            }.padding(.vertical, 6)
                        }
                    }
                }
                Section {
                    TextField("Local or Tailscale IPv4 address", text: $address)
                        .keyboardType(.numbersAndPunctuation).autocorrectionDisabled()
                    Button("Verify and update") { Task { await workspace.changeAddress(address) } }
                        .disabled(address.isEmpty || workspace.working)
                } header: { Text("Mac address") }
                footer: {
                    Text("Use the Wi-Fi or Tailscale address selected on the Mac hub. The original certificate must match. Keep Luma open to receive requests.")
                }
                Section {
                    Button("Unpair iPhone", role: .destructive) { forgetOnly = false; confirming = true }
                    if !workspace.online {
                        Button("Forget Mac on this iPhone", role: .destructive) { forgetOnly = true; confirming = true }
                    }
                }.disabled(workspace.working)
                Section("Home Screen") {
                    Label("Add Luma from the iOS widget gallery to start a note or timer.", systemImage: "square.grid.2x2")
                        .font(.subheadline)
                }

            }
        }
        .scrollContentBackground(.hidden).background(Color.canvas)
        .navigationTitle("Devices")
        .onAppear { address = workspace.connection?.base.host ?? "" }
        .confirmationDialog(forgetOnly ? "Remove only the local pairing?" : "Remove this iPhone from Luma?",
                            isPresented: $confirming, titleVisibility: .visible) {
            Button(forgetOnly ? "Forget Mac" : "Unpair", role: .destructive) {
                if forgetOnly { workspace.forget() }
                else { Task { await workspace.unpair() } }
            }
        } message: {
            Text(forgetOnly ? "Remove this iPhone on your Mac too. Saved notes will stay here." : "Saved notes will stay on this iPhone.")
        }
    }
}
