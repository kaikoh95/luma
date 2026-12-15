import SwiftUI

enum GoalPage: Hashable {
    case board
    case new(String?)
    case detail(String)
}

private extension Goal {
    var status: String {
        switch state {
        case "planned": "Ready to start"
        case "active": "In progress"
        case "blocked": "Needs help"
        case "review": "Ready to review"
        case "complete": "Complete"
        case "cancelled": "Stopped"
        default: state.capitalized
        }
    }
}

private struct GoalProgress: View {
    let goal: Goal

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text(goal.status).font(.subheadline.bold())
                    .foregroundStyle(goal.state == "blocked" ? Color.orange : Color.lagoon)
                Spacer()
                Text("\(goal.index) of \(goal.steps.count)").font(.caption.monospacedDigit())
                    .foregroundStyle(Color.muted)
            }
            ProgressView(value: Double(goal.index), total: Double(max(1,goal.steps.count)))
                .accessibilityLabel("Completed steps")
        }
    }
}

struct GoalBoard: View {
    let workspace: Workspace
    private var open: [Goal] { workspace.goals.filter { !$0.finished } }
    private var finished: [Goal] { workspace.goals.filter(\.finished) }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if workspace.goals.isEmpty {
                    VStack(spacing: 14) {
                        Companion(size: 76, working: workspace.working).padding(.vertical, 12)
                        Text("One step at a time").font(.title2.bold())
                        Text(workspace.canWrite
                             ? "Turn a brief into a finished draft or run a sequence of actions on a device."
                             : "Plan a sequence of actions. Each step waits for the previous one to finish.")
                            .foregroundStyle(Color.muted).multilineTextAlignment(.center)
                    }.padding(12)
                }
                NavigationLink(value: GoalPage.new(nil)) {
                    Label("New goal", systemImage: "plus")
                        .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                .disabled(!workspace.online)
                if !workspace.online {
                    Label("Reconnect to the coordinator to sync goals.", systemImage: "wifi.exclamationmark")
                        .font(.subheadline).foregroundStyle(Color.muted)
                }
                NavigationLink(value: SchedulePage.board) {
                    HStack {
                        Label("Schedules", systemImage: "calendar.badge.clock").font(.headline)
                        Spacer()
                        let active = workspace.schedules.filter { $0.status == "active" }.count
                        Text(active == 0 ? "Manage" : "\(active) active").font(.subheadline)
                        Image(systemName: "chevron.right").font(.caption.bold())
                    }.foregroundStyle(Color.lagoon)
                        .padding(.horizontal, 18).frame(minHeight: 54).background(Color.foam, in: RoundedRectangle(cornerRadius: 18))
                }
                rows(open, title: "Open")
                rows(finished, title: "Past goals")
            }.padding(20)
        }
        .background(Color.canvas)
        .navigationTitle("Goals")
        .refreshable { await workspace.refresh() }
    }

    @ViewBuilder
    private func rows(_ goals: [Goal], title: String) -> some View {
        if !goals.isEmpty {
            Text(title).font(.headline)
            ForEach(goals) { goal in
                NavigationLink(value: GoalPage.detail(goal.id)) {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack {
                            Label(goal.mode == "write" ? "Writing" : workspace.label(goal.target),
                                  systemImage: goal.mode == "write" ? "text.badge.star" : "checklist")
                                .font(.caption.weight(.medium)).foregroundStyle(Color.muted)
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.muted)
                        }
                        Text(verbatim: goal.brief).font(.headline).lineLimit(2)
                            .multilineTextAlignment(.leading)
                        GoalProgress(goal: goal)
                    }.card()
                }.buttonStyle(.plain)
            }
        }
    }
}

struct GoalEditor: View {
    let workspace: Workspace
    let showPlan: (Goal) -> Void
    @State private var writing: Bool
    @State private var brief: String
    @State private var target: String
    @State private var visible = false
    @FocusState private var focused: Bool

    init(workspace: Workspace, clipID: String?, showPlan: @escaping (Goal) -> Void) {
        self.workspace = workspace
        self.showPlan = showPlan
        _writing = State(initialValue: workspace.canWrite)
        _target = State(initialValue: workspace.target)
        let clip = workspace.snapshot?.clips?.first { $0.id == clipID }
        _brief = State(initialValue: clip.map { "Rewrite this clearly and concisely.\n\n" + $0.text } ?? "")
    }

    private var tooLong: Bool { brief.utf16.count > 1500 }
    private var ready: Bool {
        workspace.online && !workspace.working && !tooLong &&
        !brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        (writing ? workspace.canWrite : workspace.snapshot?.devices.contains { $0.id == target } == true)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if workspace.canWrite {
                    Picker("Goal type", selection: $writing) {
                        Text("AI writing").tag(true)
                        Text("Routine").tag(false)
                    }.pickerStyle(.segmented)
                } else {
                    Text("AI writing needs a coordinator with AI enabled.")
                        .font(.footnote).foregroundStyle(Color.muted)
                }
                VStack(alignment: .leading, spacing: 14) {
                    if writing { ProviderNotice(service: workspace.snapshot?.intelligence) }
                    Text(writing ? "What should Luma write?" : "What should happen?")
                        .font(.title3.bold())
                    Text(writing
                         ? "The selected AI drafts, checks and revises the text. The final draft stays in this goal."
                         : "Enter up to eight commands, one per line. After you start, eligible actions run automatically on your devices.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                    if !writing {
                        Picker("Destination", selection: $target) {
                            ForEach(workspace.snapshot?.devices ?? []) { device in
                                Text(workspace.label(device.id) + (device.online ? "" : " · Offline")).tag(device.id)
                            }
                        }.pickerStyle(.menu)
                        if let selected = workspace.snapshot?.devices.first(where: { $0.id == target }) {
                            Text(selected.capabilities.map(Capability.title).joined(separator: " · "))
                                .font(.caption).foregroundStyle(Color.muted)
                        }
                    }
                    Divider()
                    TextField(writing ? "Invite friends to a picnic at 11 am…" : "Note start focus session\nSet a 25 minute timer",
                              text: $brief, axis: .vertical)
                        .lineLimit(5...14).focused($focused)
                    HStack {
                        if writing, let clips = workspace.snapshot?.clips?.filter({ $0.isText }), !clips.isEmpty {
                            Menu {
                                ForEach(clips) { clip in
                                    Button(String(clip.text.prefix(52))) {
                                        brief += (brief.isEmpty ? "" : "\n\n") + clip.text
                                    }
                                }
                            } label: {
                                Label("Add clip", systemImage: "clipboard")
                            }
                        }
                        Spacer()
                        Text("\(brief.utf16.count) / 1500")
                            .foregroundStyle(tooLong ? Color.red : Color.muted)
                            .monospacedDigit()
                    }.font(.footnote)
                }.card()
                if tooLong {
                    Text("Shorten the brief before previewing.").font(.footnote).foregroundStyle(Color.red)
                }
                Button {
                    focused = false
                    let change = GoalChange.create(mode: writing ? "write" : "routine", brief: brief,
                                                   target: writing ? workspace.connection?.id ?? "mac" : target)
                    Task {
                        guard let goal = await workspace.apply(change), visible else { return }
                        showPlan(goal)
                    }
                } label: {
                    Text("Preview steps").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
                }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).disabled(!ready)
                Text("The coordinator saves your plan. Work begins when you approve the steps.")
                    .font(.footnote).foregroundStyle(Color.muted)
            }.padding(20)
        }
        .navigationTitle("New goal")
        .scrollDismissesKeyboard(.interactively)
        .background(Color.canvas)
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .onChange(of: workspace.snapshot?.devices.map(\.id)) { _, _ in
            if let state = workspace.snapshot { target = state.target(orSelf: target) }
        }
        .onChange(of: workspace.canWrite) { _, enabled in
            if !enabled { writing = false }
        }
    }
}

struct GoalDetail: View {
    let workspace: Workspace
    let id: String
    @State private var confirmation: GoalOperation?
    @State private var copied = false
    @Environment(\.dismiss) private var dismiss
    private var goal: Goal? { workspace.goals.first { $0.id == id } }
    private var busy: Bool { workspace.working || !workspace.online }

    var body: some View {
        ScrollView {
            if let goal {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 14) {
                        Label(goal.mode == "write" ? "AI writing" : workspace.label(goal.target),
                              systemImage: goal.mode == "write" ? "sparkles" : "checklist")
                            .font(.subheadline.weight(.medium)).foregroundStyle(Color.muted)
                        Text(verbatim: goal.brief).font(.headline).textSelection(.enabled)
                        GoalProgress(goal: goal)
                    }.card()
                    if let output = goal.finalDraft { draft(output) }
                    if goal.state == "active", let jobID = goal.current?.jobId,
                       let job = workspace.requests.first(where: { $0.id == jobID }) {
                        Text("Review on this iPhone").font(.headline)
                        RequestCard(workspace: workspace, job: job)
                    }
                    VStack(alignment: .leading, spacing: 15) {
                        ForEach(goal.steps.indices, id: \.self) { index in
                            if index > 0 { Divider() }
                            stepRow(goal.steps[index])
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).card()
                    controls(goal).disabled(busy)
                    if !workspace.online {
                        Text("Reconnect to the coordinator to continue.").font(.footnote).foregroundStyle(Color.muted)
                    }
                }.padding(20)
            } else {
                ContentUnavailableView("Goal unavailable", systemImage: "checklist")
            }
        }
        .background(Color.canvas)
        .navigationTitle("Goal")
        .refreshable { await workspace.refresh() }
        .alert(confirmation == .retry ? "Retry this step?" : confirmation == .remove ? "Remove this goal?" : "Stop this goal?",
               isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
               presenting: confirmation) { op in
            Button(op == .retry ? "Retry" : op == .remove ? "Remove" : "Stop",
                   role: op == .retry ? nil : .destructive) { run(op) }
            Button("Go back", role: .cancel) {}
        } message: { op in
            switch op {
            case .retry: Text("Check the receiving device first. If the previous action ran without a receipt, retrying may repeat it.")
            case .remove: Text("This removes the plan and its drafts. Completed actions stay in place.")
            default: Text("An action already running may finish. Later steps will stop.")
            }
        }
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(2)); copied = false } catch {}
        }
    }

    private func stepRow(_ step: GoalStep) -> some View {
        let icons = ["running":"hourglass", "queued":"circle.dotted", "blocked":"exclamationmark.circle",
                     "done":"checkmark.circle.fill", "cancelled":"xmark.circle"]
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: icons[step.state] ?? "circle")
                .foregroundStyle(step.state == "blocked" ? Color.orange : Color.lagoon)
                .accessibilityLabel(step.state)
            VStack(alignment: .leading, spacing: 6) {
                Text(step.title).font(.subheadline.weight(.semibold))
                if let detail = step.detail, !detail.isEmpty {
                    if step.state == "done" && ["draft", "check"].contains(step.kind) {
                        DisclosureGroup(step.kind == "draft" ? "Read draft" : "Read review") {
                            Text(verbatim: detail).textSelection(.enabled).padding(.top, 6)
                        }.font(.subheadline)
                    } else if step.kind != "revise" || step.state != "done" {
                        Text(verbatim: detail).font(.footnote).foregroundStyle(Color.muted)
                    }
                }
            }
        }
    }

    private func draft(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Final draft").font(.headline)
                Spacer()
                Button {
                    UIPasteboard.general.setItems([["public.utf8-plain-text": text]], options: [.localOnly: true])
                    copied = true
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                }.buttonStyle(.bordered).buttonBorderShape(.capsule)
            }
            Text(verbatim: text).textSelection(.enabled)
            Text("Check the facts before using this draft.").font(.footnote).foregroundStyle(Color.muted)
        }.card()
    }

    @ViewBuilder
    private func controls(_ goal: Goal) -> some View {
        switch goal.state {
        case "planned": primary("Approve plan", .start)
        case "blocked": primary("Retry this step", .retry)
        case "review": primary("Mark complete", .accept)
        default: EmptyView()
        }
        if goal.schedulable {
            NavigationLink(value: SchedulePage.new(goal.id)) {
                Label("Schedule this goal", systemImage: "calendar.badge.plus")
                    .frame(maxWidth: .infinity, minHeight: 44)
            }.buttonStyle(.bordered).buttonBorderShape(.capsule)
        }
        Button(goal.finished ? "Remove goal" : "Stop goal", role: .destructive) {
            confirmation = goal.finished ? .remove : .cancel
        }.frame(maxWidth: .infinity, minHeight: 44)
    }

    private func primary(_ name: String, _ operation: GoalOperation) -> some View {
        Button {
            if operation == .retry { confirmation = .retry }
            else { run(operation) }
        } label: {
            Text(name).font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
        }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
    }

    private func run(_ operation: GoalOperation) {
        Task {
            if await workspace.apply(.update(operation, id: id)) != nil, operation == .remove { dismiss() }
        }
    }
}
