import SwiftUI

struct Home: View {
    @Bindable var workspace: Workspace
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .center, spacing: 16) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("What’s next?").font(.largeTitle.bold())
                        if workspace.online {
                            NavigationLink(value: AccountPage.directory) {
                                Label(workspace.snapshot?.account?.name ?? "Connected",
                                      systemImage: "person.crop.circle.badge.checkmark")
                                    .foregroundStyle(Color.lagoon).font(.subheadline.weight(.medium)).lineLimit(1)
                            }.accessibilityHint("Account and sharing")
                        } else {
                            NavigationLink(value: "devices") {
                                Label("Check connection", systemImage: "wifi.exclamationmark")
                                    .font(.footnote)
                            }
                        }
                    }
                    Spacer()
                    Companion(size: 74, working: workspace.working, attentive: !workspace.requests.isEmpty)
                }.padding(.top, 10)
                composer
                ForEach(workspace.offers.reversed()) { offer in
                    PlacementCard(workspace: workspace, offer: offer)
                }
                if !workspace.reply.isEmpty {
                    Text(workspace.reply).font(.subheadline).foregroundStyle(Color.muted)
                }
                NavigationLink(value: "usage") {
                    HStack(spacing: 8) {
                        Label("Usage", systemImage: "chart.bar")
                        Spacer()
                        if let metrics = workspace.snapshot?.metrics {
                            let current = metrics.current(workspace.chatID) ?? .zero
                            Text("≈ \(current.tokenCount.formatted()) tokens · \(current.costLabel)")
                                .monospacedDigit().multilineTextAlignment(.trailing)
                        }
                        Image(systemName: "chevron.right").font(.caption.bold())
                    }
                    .font(.subheadline.weight(.medium)).foregroundStyle(Color.lagoon)
                    .frame(minHeight: 44).contentShape(Rectangle())
                }.accessibilityHint("This chat, account totals and recent sessions")
                NavigationLink(value: GoalPage.board) {
                    HStack {
                        Label("Goals", systemImage: "checklist").font(.headline)
                        Spacer()
                        let count = workspace.goals.filter { !$0.finished }.count
                        Text(count == 0 ? "Plan something" : "\(count) open").font(.subheadline)
                        Image(systemName: "chevron.right").font(.caption.bold())
                    }.foregroundStyle(Color.lagoon)
                        .padding(.horizontal, 18).frame(minHeight: 54).background(Color.foam, in: RoundedRectangle(cornerRadius: 18))
                }
                ForEach(workspace.timers) { timer in
                    HStack {
                        Image(systemName: "timer").foregroundStyle(Color.lagoon)
                        Text(timerInterval: Date.distantPast...timer.end, countsDown: true)
                            .monospacedDigit().font(.title3.bold())
                        Spacer()
                        Button("Cancel") { workspace.cancel(timer) }
                            .accessibilityLabel("Cancel this timer")
                    }.card()
                }
                if !workspace.requests.isEmpty {
                    Text("Review on this iPhone").font(.headline).padding(.top, 8)
                    ForEach(workspace.requests) { job in
                        RequestCard(workspace: workspace, job: job)
                    }
                }
                HStack {
                    Text("Activity").font(.headline)
                    Spacer()
                    if !workspace.local.receipts.isEmpty {
                        Label("Syncing results", systemImage: "arrow.triangle.2.circlepath")
                            .font(.caption).foregroundStyle(Color.muted)
                    }
                }.padding(.top, 8)
                if workspace.history.isEmpty {
                    Text("Your sent requests and completed actions appear here.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                } else {
                    LazyVStack(spacing: 14) {
                        ForEach(workspace.history) { job in
                            HistoryRow(workspace: workspace, job: job)
                            Divider()
                        }
                    }
                }
            }.padding(20)
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await workspace.refresh() }
        .onChange(of: workspace.focusTrigger, initial: true) { _, value in
            if value > 0 { focused = true }
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 16) {
            TextField("Ask Luma to do something…", text: $workspace.draft, axis: .vertical)
                .font(.title3).lineLimit(2...6).focused($focused)
                .accessibilityLabel("Request")
            HStack {
                Menu {
                    ForEach(workspace.snapshot?.devices ?? []) { device in
                        Button {
                            workspace.target = device.id
                        } label: {
                            Label(workspace.label(device.id) + (device.online ? "" : " · Offline"),
                                  systemImage: workspace.target == device.id ? "checkmark" : device.symbol)
                        }
                    }
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: workspace.selected?.symbol ?? "laptopcomputer")
                        Text(workspace.label(workspace.target)).lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption2.bold())
                    }.font(.subheadline.weight(.medium)).foregroundStyle(Color.lagoon)
                        .padding(.horizontal, 14).frame(height: 44).background(Color.foam, in: Capsule())
                }.accessibilityLabel("Target device, \(workspace.label(workspace.target))")
                Spacer()
                Button {
                    focused = false
                    Task { await workspace.send() }
                } label: {
                    if workspace.working {
                        ProgressView().tint(.white).frame(width: 46, height: 46)
                    } else {
                        Image(systemName: "arrow.up").font(.title3.bold()).frame(width: 46, height: 46)
                            .foregroundStyle(.white)
                    }
                }
                .background(Color.ink, in: Circle())
                .accessibilityLabel("Send request")
                .disabled(!workspace.online || workspace.working || workspace.selected == nil ||
                            workspace.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if let device = workspace.selected, device.shared == true {
                Label("Shared by " + (device.accountName ?? "another account") + " · " +
                      device.capabilities.map(Capability.title).joined(separator: " · "), systemImage: "person.2")
                    .font(.caption).foregroundStyle(Color.muted)
            }
            if workspace.selected?.online == false {
                Text("This device is offline. Open Luma there to receive requests.")
                    .font(.caption).foregroundStyle(Color.muted)
            }
            if workspace.draft.isEmpty, let selected = workspace.selected {
                Divider()
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 16) {
                        if selected.capabilities.contains("launch") {
                            if selected.platform == "windows" { suggestion("Notepad", "note.text", "Open Notepad") }
                            else { suggestion("Safari", "safari", "Open Safari") }
                        }
                        if selected.capabilities.contains("timer") { suggestion("5 min", "timer", "Set a 5 minute timer") }
                        if selected.capabilities.contains("note") { suggestion("Note", "square.and.pencil", "Note ") }
                        if selected.capabilities.contains("maps") { suggestion("Maps", "map", "Map ") }
                        if selected.capabilities.contains("reminder") { suggestion("Remind", "list.bullet", "Remind me to ") }
                        if selected.capabilities.contains("clipboard") { suggestion("Copy", "clipboard", "Copy ") }
                        if selected.capabilities.contains("open_url") { suggestion("Link", "link", "Open https://") }
                        if selected.capabilities.contains("browse") { suggestion("Browser", "safari", "Open Safari and go to https://example.com") }
                        if selected.capabilities.contains("volume") { suggestion("Volume", "speaker.wave.2", "Set volume to 30%") }
                        if selected.capabilities.contains("window") { suggestion("Window", "macwindow", "Tile window left") }
                        if selected.capabilities.contains("shortcut") { suggestion("Shortcut", "bolt", "Run shortcut ") }
                    }
                }
            }
        }.card()
    }

    private func suggestion(_ title: String, _ icon: String, _ value: String) -> some View {
        Button {
            workspace.draft = value
            focused = true
        } label: {
            Label(title, systemImage: icon).font(.subheadline).frame(minHeight: 32)
        }
    }
}

struct RequestCard: View {
    let workspace: Workspace
    let job: Job
    private var command: Command? { try? Command(action: job.action, value: job.value) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("From " + (workspace.snapshot?.sender(of: job) ?? workspace.label(job.from)), systemImage: "arrow.down.left")
                .font(.caption.weight(.medium)).foregroundStyle(Color.muted)
            Text(command?.label ?? "Unsupported request").font(.headline)
            Text(verbatim: job.action == "timer" ? "\(job.value) seconds" : job.value)
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 12) {
                Button("Decline") { Task { await workspace.dismiss(job) } }
                    .buttonStyle(.bordered).buttonBorderShape(.capsule)
                Spacer()
                Button("Run here") { Task { await workspace.approve(job) } }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(command == nil)
            }.controlSize(.large).disabled(workspace.working || !workspace.online)
        }.card()
    }
}

private struct HistoryRow: View {
    let workspace: Workspace
    let job: Job

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: job.target == workspace.connection?.id ? "arrow.down.left" : "arrow.up.right")
                .font(.subheadline.bold()).foregroundStyle(Color.lagoon)
                .frame(width: 34, height: 34).background(Color.foam, in: Circle())
            VStack(alignment: .leading, spacing: 5) {
                Text(job.summary).font(.subheadline.weight(.medium))
                let incoming = job.from != workspace.connection?.id && job.target == workspace.connection?.id
                let device = incoming ? "From " + (workspace.snapshot?.sender(of: job) ?? workspace.label(job.from)) : workspace.label(job.target)
                Text(device + " · " + (job.status == "pending" ? (job.approvalCurrent ? "Approved remotely" : "Awaiting review") : job.status.capitalized))
                    .font(.caption).foregroundStyle(job.status == "failed" ? Color.red : Color.muted)
                if !job.result.isEmpty {
                    Text(job.result).font(.footnote).foregroundStyle(Color.muted)
                }
            }
            Spacer()
            if job.status == "pending", job.from == workspace.connection?.id {
                Button("Cancel") { Task { await workspace.dismiss(job) } }.font(.subheadline)
                    .disabled(workspace.working || !workspace.online)
            }
        }
    }
}

private struct PlacementCard: View {
    let workspace: Workspace
    let offer: PlacementOffer

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Choose a device", systemImage: "arrow.triangle.branch")
                .font(.subheadline.bold()).foregroundStyle(Color.lagoon)
            Text(offer.summary).font(.headline)
            let canRun = workspace.snapshot?.allowsApproval(offer) == true
            Text(workspace.label(offer.original) + " is near its limit. " + (canRun
                 ? "Approve now to skip a second review, or send for approval on the receiving device."
                 : "The receiving device still needs to approve the request."))
                .font(.subheadline).foregroundStyle(Color.muted)
            if let alternative = offer.alternative {
                if canRun {
                    Button {
                        Task { await workspace.choose(offer, target: alternative, approve: true) }
                    } label: {
                        Label("Approve & run on " + workspace.label(alternative), systemImage: "checkmark.circle")
                            .frame(maxWidth: .infinity, minHeight: 42)
                    }.buttonStyle(.borderedProminent)
                }
                destination(alternative, label: canRun ? "Send for review" : "Send instead to")
            }
            destination(offer.original, label: "Keep original")
            HStack {
                Text("Expires at " + offer.deadline.formatted(date: .omitted, time: .standard))
                    .font(.caption).foregroundStyle(Color.muted)
                Spacer()
                Button("Discard", role: .destructive) { Task { await workspace.choose(offer, target: nil) } }
                    .frame(minHeight: 44)
            }
        }
        .card().disabled(workspace.working || !workspace.online)
    }

    @ViewBuilder
    private func destination(_ id: String, label: String) -> some View {
        if let device = workspace.snapshot?.devices.first(where: { $0.id == id }) {
            Button {
                Task { await workspace.choose(offer, target: id) }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: device.symbol)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(device.online ? label : "Offline").font(.caption)
                        Text(workspace.label(id)).font(.subheadline.weight(.semibold))
                    }
                    Spacer()
                    Image(systemName: "arrow.right")
                }
                .multilineTextAlignment(.leading).frame(minHeight: 44)
            }
            .buttonStyle(.bordered).disabled(!device.online)
        }
    }
}
