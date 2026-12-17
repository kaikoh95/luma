import SwiftUI
import Accessibility

struct Home: View {
    @Bindable var workspace: Workspace
    let visible: Bool
    @Environment(\.scenePhase) private var phase
    @State private var feed: [RunEvent] = []
    @State private var reading: Workspace.StreamScope?
    @FocusState private var focused: Bool
    @State private var steering: ChatSession?
    @State private var continuing: AgentCheckpoint?
    @State private var returnFocus = false
    @Environment(\.dynamicTypeSize) private var textSize
    private var stream: Workspace.StreamScope? {
        visible && phase == .active && steering == nil && continuing == nil && workspace.issue == nil ? workspace.streamScope : nil
    }
    private var controls: AnyLayout {
        textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) :
            AnyLayout(HStackLayout(spacing: 10))
    }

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
                    Companion(size: 74, working: workspace.working || workspace.chat?.planning == true, attentive: !workspace.requests.isEmpty)
                }.padding(.top, 10)
                composer
                PhoneModelView(whenReadyOnly: true)
                if let goalID = workspace.chat?.goalId, workspace.goals.contains(where: { $0.id == goalID }) {
                    NavigationLink(value: GoalPage.detail(goalID)) {
                        Label(workspace.chat?.state == "review" ? "Review plan" : "View goal", systemImage: "list.bullet.clipboard")
                            .frame(minHeight: 44)
                    }
                }
                ForEach(workspace.offers.reversed()) { offer in
                    PlacementCard(workspace: workspace, offer: offer)
                }
                if !workspace.reply.isEmpty {
                    Text(verbatim: workspace.reply).font(.subheadline).foregroundStyle(Color.ink)
                        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }
                if let turn = workspace.chat { RunReceipt(turn: turn) }
                NavigationLink(value: "usage") {
                    HStack(spacing: 8) {
                        Label("Chat usage", systemImage: "chart.bar")
                        Spacer()
                        if let metrics = workspace.snapshot?.metrics {
                            let current = metrics.current(workspace.chatID) ?? .zero
                            Text("\(current.tokenLabel) · \(current.costLabel)")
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
        .sheet(item: $steering) { turn in
            SteerTurn(workspace: workspace, turn: turn)
        }
        .sheet(item: $continuing, onDismiss: {
            if returnFocus && workspace.chat?.active != true { focused = true }
            returnFocus = false
        }) { scope in
            ContinueTurn(workspace: workspace, scope: scope)
        }
        .refreshable { await workspace.refresh() }
        .task(id: stream) {
            feed = []
            reading = stream
            guard let stream else { return }
            await workspace.follow(stream) { events in
                if !Task.isCancelled && reading == stream { feed = events }
            }
            if !Task.isCancelled && reading == stream { feed = [] }
        }
        .onChange(of: workspace.focusTrigger, initial: true) { _, value in
            if value > 0 { focused = true }
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 16) {
            if workspace.snapshot?.chatSessions != nil { chatPicker }
            if let turn = workspace.chat, turn.active {
                progress(turn)
            } else {
                if let scope = workspace.checkpoint {
                    controls {
                        Label(workspace.chat?.paused == true ? "Agent paused" : "Review Agent work",
                              systemImage: "bookmark.fill")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                        if !textSize.isAccessibilitySize { Spacer() }
                        Button("Continue") {
                            returnFocus = focused
                            focused = false
                            continuing = scope
                        }.buttonStyle(.bordered).buttonBorderShape(.capsule)
                            .disabled(workspace.working)
                            .accessibilityHint("Review the original task and edit the follow-up before sending.")
                    }
                    Divider()
                }
                let agent = workspace.mode.usesAgent(workspace.draft)
                let prefixed = AgentService.requested(workspace.draft)
                if workspace.snapshot?.ownerAgent != nil || workspace.mode.selected {
                    Picker("Conversation mode", selection: Binding(
                        get: { workspace.mode.usesAgent(workspace.draft) }, set: { workspace.selectAgent($0) }
                    )) {
                        Text("Chat").tag(false)
                        Text("Agent").tag(true)
                    }.pickerStyle(.segmented)
                        .disabled(prefixed || workspace.working)
                        .accessibilityHint("Choose which provider handles this request.")
                }
                if prefixed {
                    Text("Remove “Agent:” to switch to Chat.").font(.footnote).foregroundStyle(Color.muted)
                }
                if workspace.chat == nil { ChatProvider(state: workspace.snapshot, agent: agent) }
                request
            }
        }.card()
    }

    private var chatPicker: some View {
        controls {
            Menu {
                ForEach(workspace.chats) { turn in
                    Button {
                        focused = false
                        Task { await workspace.openChat(turn.chatId) }
                    } label: {
                        let stamp = (try? Date(turn.updatedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))?
                            .formatted(date: .abbreviated, time: .shortened) ?? String(turn.chatId.uuidString.prefix(6))
                        Label(turn.title + " · " + workspace.label(turn.target) + " · " + stamp,
                              systemImage: turn.chatId == workspace.chatID ? "checkmark" : turn.active ? "clock" : "bubble.left")
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "bubble.left.and.bubble.right")
                    let count = workspace.chats.filter(\.active).count
                    Text(count == 0 ? "Chats" : "Chats · \(count) active")
                    Image(systemName: "chevron.down").font(.caption2.bold())
                }.frame(minHeight: 44)
            }
            .disabled(workspace.chats.isEmpty)
            .accessibilityHint("Return to a recent conversation or check work in progress.")
            if !textSize.isAccessibilitySize { Spacer() }
            Button { workspace.newChat() } label: {
                Label("New chat", systemImage: "square.and.pencil").frame(minHeight: 44)
            }
            .accessibilityHint("Keeps other conversations running.")
        }.font(.subheadline.weight(.semibold)).disabled(workspace.working)
    }

    private func progress(_ turn: ChatSession) -> some View {
        let live = stream != nil && reading == stream && feed.last?.seq == turn.agent?.liveCursor && !feed.isEmpty
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                if workspace.online {
                    ProgressView().accessibilityHidden(true)
                } else {
                    Image(systemName: "wifi.exclamationmark")
                }
                VStack(alignment: .leading, spacing: 4) {
                    controls {
                        Text(workspace.online ? turn.title : "Reconnecting…").font(.headline)
                        if stream != nil, let start = turn.agent?.startedAt, start <= .now {
                            Text(start, style: .timer).font(.subheadline).monospacedDigit()
                                .foregroundStyle(Color.muted).accessibilityLabel("Elapsed time")
                        }
                    }
                    Text(verbatim: (live ? "" : turn.detail + " · ") + workspace.label(turn.target))
                        .font(.subheadline).foregroundStyle(Color.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }.accessibilityElement(children: .combine)
            if live { LiveSteps(events: feed) }
            if workspace.canPause(turn) {
                Button {
                    Task { await workspace.interrupt(turn, operation: .pause) }
                } label: {
                    Label("Pause", systemImage: "pause.fill")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }.buttonStyle(.bordered).buttonBorderShape(.capsule)
                    .disabled(workspace.working || !workspace.online)
                    .accessibilityHint("Keep verified work and review it later with Continue.")
            }
            controls {
                Button {
                    focused = false
                    steering = turn
                } label: {
                    Label("Steer", systemImage: "arrow.triangle.branch")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(workspace.snapshot?.devices.contains(where: { $0.id == turn.target }) != true)
                    .accessibilityHint("Replace the current task with new instructions.")
                Button(role: .destructive) {
                    Task { await workspace.interrupt(turn, operation: .stop) }
                } label: {
                    Label("Stop", systemImage: "stop.fill")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }.buttonStyle(.bordered).buttonBorderShape(.capsule)
                    .accessibilityHint("Stops pending work. Actions already running may still finish.")
            }.disabled(workspace.working || !workspace.online)
            Text(workspace.canPause(turn)
                ? "Pause keeps verified work. Stop ends the task. Actions already running may still finish."
                : "Actions already running may still finish.")
                .font(.footnote).foregroundStyle(Color.muted)
        }
    }

    @ViewBuilder private var request: some View {
        let agent = workspace.mode.usesAgent(workspace.draft)
        TextField(agent ? "Give Agent a task…" : "Ask Luma to do something…", text: $workspace.draft, axis: .vertical)
            .font(.title3).lineLimit(2...6).focused($focused)
            .accessibilityLabel("Request")
        if workspace.draft.utf16.count > 2000 {
            Text("Shorten your request to 2,000 characters.").font(.footnote).foregroundStyle(.red)
        }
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
                    ProgressView().tint(Color.canvas).frame(width: 46, height: 46)
                } else {
                    Image(systemName: "arrow.up").font(.title3.bold()).frame(width: 46, height: 46)
                        .foregroundStyle(Color.canvas)
                }
            }
            .background(Color.lagoon, in: Circle())
            .accessibilityLabel(agent ? "Send Agent task" : "Send request")
            .disabled(!workspace.online || workspace.working || workspace.selected == nil ||
                        (agent && workspace.snapshot?.ownerAgent == nil) || workspace.draft.utf16.count > 2000 ||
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

private struct LiveSteps: View {
    let events: [RunEvent]

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text("Recent updates").font(.caption.weight(.semibold)).foregroundStyle(Color.muted)
            ForEach(events, id: \.seq) { event in
                let current = event.seq == events.last?.seq
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Image(systemName: event.state == "complete" ? "checkmark.circle.fill" :
                            event.state == "waiting" ? "clock" : current ? "waveform" : "circle")
                        .frame(width: 16).foregroundStyle(Color.lagoon).accessibilityHidden(true)
                    Text(verbatim: event.text).font(current ? .subheadline.weight(.semibold) : .footnote)
                        .foregroundStyle(current ? Color.ink : Color.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12).background(Color.foam, in: RoundedRectangle(cornerRadius: 15))
        .accessibilityElement(children: .combine)
        .task(id: events.last?.text) {
            // Let fast steps settle. Never move focus away from Stop or Steer.
            guard UIAccessibility.isVoiceOverRunning, let latest = events.last else { return }
            do { try await Task.sleep(for: .milliseconds(1200)) } catch { return }
            var message = AttributedString(latest.text)
            message.accessibilitySpeechAnnouncementPriority = .low
            AccessibilityNotification.Announcement(message).post()
        }
    }
}

private struct ChatProvider: View {
    let state: Snapshot?
    let agent: Bool

    var body: some View {
        if agent {
            VStack(alignment: .leading, spacing: 5) {
                if let service = state?.ownerAgent {
                    Label("Luma Intelligence · \(service.provider)", systemImage: "sparkles")
                        .font(.footnote.weight(.semibold)).foregroundStyle(Color.ink)
                    Text(service.external == false
                         ? "Your coordinator handles reasoning and sends actions to the selected device."
                         : "Your coordinator sends prompts, recent messages and tool results to your provider. Your provider’s rates and limits apply.")
                        .font(.footnote).foregroundStyle(Color.muted)
                } else {
                    Text("Agent is unavailable for this account. Check settings on the coordinator.")
                        .font(.footnote).foregroundStyle(Color.muted)
                }
            }.accessibilityElement(children: .combine)
        } else {
            ProviderNotice(service: state?.intelligence)
        }
    }
}

private struct ContinueTurn: View {
    let workspace: Workspace
    let scope: AgentCheckpoint
    @State private var text = "Continue from the last verified step and finish the remaining work."
    @State private var status: ChatStatus?
    @State private var failed = false
    @State private var submitted = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if submitted {
                        ProgressView("Checking the chat and sending…")
                    } else if failed || workspace.checkpoint != scope {
                        Label("The task or access changed, or the coordinator is offline. Close this review and refresh the chat. Nothing was sent.",
                              systemImage: "exclamationmark.circle").foregroundStyle(Color.ink)
                    } else if let status {
                        details(status)
                        ChatProvider(state: workspace.snapshot, agent: true)
                        Text("Follow-up instructions").font(.headline)
                        TextField("What should Agent do next?", text: $text, axis: .vertical)
                            .lineLimit(3...10).accessibilityLabel("Follow-up instructions").card()
                        if text.utf16.count > 2000 {
                            Text("Shorten your instructions to 2,000 characters.").font(.footnote).foregroundStyle(.red)
                        }
                        Text("Agent will use this chat’s verified work. Your draft and device selection stay unchanged.")
                            .font(.footnote).foregroundStyle(Color.muted)
                        Button {
                            guard !submitted else { return }
                            submitted = true
                            Task {
                                await workspace.resume(scope, receipt: status, text: text)
                                dismiss()
                            }
                        } label: {
                            Label("Send follow-up", systemImage: "arrow.up")
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                            .disabled(workspace.working || phase != .active || text.utf16.count > 2000 ||
                                      text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    } else {
                        ProgressView("Checking verified work…")
                    }
                }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
            }.background(Color.canvas)
                .navigationTitle("Review continuation").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }.disabled(submitted)
                    }
                }
        }.interactiveDismissDisabled(submitted)
            .task {
                do { status = try await workspace.review(scope) }
                catch { if !Task.isCancelled { failed = true } }
            }
    }

    private func details(_ status: ChatStatus) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(workspace.label(scope.machine.id), systemImage: scope.machine.symbol)
                .font(.headline).foregroundStyle(Color.ink)
            if scope.machine.id != scope.previous.id {
                Text("Last action on \(workspace.label(scope.previous.id))").font(.subheadline)
            }
            if let date = try? Date(scope.turn.updatedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
                Text("This chat · \(date.formatted(date: .abbreviated, time: .shortened))")
                    .font(.footnote).foregroundStyle(Color.muted)
            }
            if let goal = status.originalGoal, !goal.isEmpty {
                Text("Original task").font(.subheadline.weight(.semibold))
                Text(verbatim: goal).textSelection(.enabled)
            } else {
                Text("This coordinator didn’t include the original task. Check the latest result before continuing.")
                    .font(.footnote)
            }
            if let recent = status.session.agent?.verified, !recent.isEmpty {
                Divider()
                Text("Recent verified steps").font(.subheadline.weight(.semibold))
                ForEach(recent.indices, id: \.self) { index in
                    Label(recent[index], systemImage: "checkmark.circle").font(.subheadline)
                }
            }
            if let reply = status.result?.reply {
                Text(verbatim: reply).font(.footnote).foregroundStyle(Color.muted).textSelection(.enabled)
            }
        }.card()
    }
}

private struct SteerTurn: View {
    let workspace: Workspace
    let turn: ChatSession
    @State private var text = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    private var canReplace: Bool {
        workspace.chat?.turnId == turn.turnId && workspace.chat?.target == turn.target && workspace.chat?.active == true &&
        (workspace.chat?.agent != nil) == (turn.agent != nil) &&
        workspace.snapshot?.devices.contains(where: { $0.id == turn.target }) == true
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Label(workspace.label(turn.target), systemImage: "arrow.triangle.branch")
                        .font(.headline).foregroundStyle(Color.lagoon)
                    Text(canReplace
                         ? "New instructions replace the rest of this task. Actions already running may still finish."
                         : "This turn has changed. Check the latest result before sending another request.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                    let agent = workspace.mode.usesAgent(text, replacing: turn)
                    ChatProvider(state: workspace.snapshot, agent: agent)
                    TextField("What should Luma do instead?", text: $text, axis: .vertical)
                        .lineLimit(4...10).focused($focused)
                        .accessibilityLabel("Replacement instructions").card()
                    if text.utf16.count > 2000 {
                        Text("Shorten your instructions to 2,000 characters.").font(.footnote).foregroundStyle(.red)
                    }
                    Button {
                        Task {
                            if await workspace.steer(turn, text: text) { dismiss() }
                        }
                    } label: {
                        Label("Replace task", systemImage: "arrow.up")
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                        .disabled(workspace.working || !workspace.online || !canReplace || text.utf16.count > 2000 ||
                                  (agent && workspace.snapshot?.ownerAgent == nil) ||
                                  text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.padding(20)
            }
            .navigationTitle("Steer this chat").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(workspace.working)
                }
            }.background(Color.canvas)
        }
        .interactiveDismissDisabled(workspace.working)
        .onAppear { focused = true }
        .alert("Luma", isPresented: Binding(get: { workspace.issue != nil },
                                            set: { if !$0 { workspace.issue = nil } })) {
            Button("OK") { workspace.issue = nil }
        } message: { Text(workspace.issue ?? "") }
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
            Label(command?.label ?? "Unsupported request", systemImage: Capability.symbol(job.action)).font(.headline)
            if job.action == "ask_ai" {
                Text(workspace.snapshot?.permitsPhoneAI(job) == true
                     ? "Apple Intelligence will return its answer to your workspace."
                     : "This question needs a fresh request from the owner. Decline it and ask again in your workspace.")
                    .font(.footnote).foregroundStyle(Color.muted)
            }
            Text(verbatim: job.action == "timer" ? "\(job.value) seconds" : job.value)
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 12) {
                Button("Decline") { Task { await workspace.dismiss(job) } }
                    .buttonStyle(.bordered).buttonBorderShape(.capsule)
                Spacer()
                Button("Run here") { Task { await workspace.approve(job) } }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(command == nil || (job.action == "ask_ai" && workspace.snapshot?.permitsPhoneAI(job) != true))
            }.controlSize(.large).disabled(workspace.working || !workspace.online)
        }.card()
    }
}

private struct HistoryRow: View {
    let workspace: Workspace
    let job: Job

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: Capability.symbol(job.action))
                .font(.body.weight(.medium)).foregroundStyle(Color.lagoon)
                .frame(width: 38, height: 38).background(Color.foam, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(job.summary).font(.subheadline.weight(.medium))
                let incoming = job.from != workspace.connection?.id && job.target == workspace.connection?.id
                let device = incoming ? "From " + (workspace.snapshot?.sender(of: job) ?? workspace.label(job.from)) : workspace.label(job.target)
                Text(device + " · " + (job.status == "pending" ? (job.approvalCurrent ? "Approved remotely" : "Awaiting review") : job.status.capitalized))
                    .font(.caption).foregroundStyle(job.status == "failed" ? Color.red : Color.muted)
                if !job.result.isEmpty {
                    Text(verbatim: job.result).font(.footnote).foregroundStyle(Color.muted).textSelection(.enabled)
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
