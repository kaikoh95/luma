import SwiftUI

enum SchedulePage: Hashable {
    case board
    case new(String)
}

private func runDate(_ date: Date, zone: String) -> String {
    var format = Date.FormatStyle(date: .abbreviated, time: .shortened)
    format.timeZone = TimeZone(identifier: zone) ?? .current
    return date.formatted(format)
}

private func frequency(_ cadence: Cadence, minutes: Int) -> String {
    if cadence != .interval { return cadence.title }
    if minutes == 60 { return "Hourly" }
    if minutes > 60 && minutes.isMultiple(of: 60) { return "Every \(minutes / 60) hours" }
    return "Every \(minutes) minutes"
}

struct ScheduleBoard: View {
    let workspace: Workspace
    private var templates: [Goal] { workspace.goals.filter(\.schedulable) }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if workspace.schedules.isEmpty {
                    VStack(spacing: 12) {
                        Image(systemName: "calendar.badge.clock").font(.largeTitle).foregroundStyle(Color.lagoon)
                        Text("Make it a habit").font(.title2.bold())
                        Text("Schedule a goal once or repeat it. Your coordinator needs to be running. Each run appears in Goals.")
                            .multilineTextAlignment(.center).foregroundStyle(Color.muted)
                    }.frame(maxWidth: .infinity).padding()
                }
                if templates.isEmpty {
                    NavigationLink(value: GoalPage.new(nil)) {
                        Label("Create a goal first", systemImage: "plus").frame(maxWidth: .infinity, minHeight: 38)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).disabled(!workspace.online)
                    Text("Use a goal that’s ready to start, ready for review or complete.")
                        .font(.footnote).foregroundStyle(Color.muted)
                } else {
                    Menu {
                        ForEach(templates) { goal in
                            NavigationLink(value: SchedulePage.new(goal.id)) {
                                Label(String(goal.brief.prefix(65)), systemImage: goal.mode == "write" ? "sparkles" : "checklist")
                            }
                        }
                    } label: {
                        Label("Schedule a goal", systemImage: "plus")
                            .font(.headline).frame(maxWidth: .infinity, minHeight: 38)
                    }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(!workspace.online)
                }
                if !workspace.online {
                    Label("Reconnect to manage schedules.", systemImage: "wifi.exclamationmark")
                        .font(.subheadline).foregroundStyle(Color.muted)
                }
                ForEach(workspace.schedules) { schedule in
                    ScheduleCard(workspace: workspace, item: schedule)
                }
            }.padding(20)
        }
        .navigationTitle("Schedules")
        .background(Color.canvas)
        .refreshable { await workspace.refresh() }
    }
}

private struct ScheduleCard: View {
    let workspace: Workspace
    let item: Schedule
    @State private var confirming: ScheduleOperation?
    private var last: Goal? { workspace.goals.first { $0.id == item.lastGoalId } }
    private var pending: Bool { last?.state == "active" || last?.state == "blocked" }
    private var active: Bool { item.status == "active" }
    private var busy: Bool { workspace.working || !workspace.online }
    private var zoneLabel: String { item.timeZone.replacingOccurrences(of: "_", with: " ") }

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: item.name).font(.headline)
                Spacer()
                Text(item.status.capitalized).font(.caption.weight(.semibold))
                    .foregroundStyle(active ? Color.lagoon : Color.muted)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(active ? Color.foam : Color.canvas, in: Capsule())
            }
            if let cadence = Cadence(rawValue: item.cadence) {
                Label(frequency(cadence, minutes: item.minutes), systemImage: "repeat")
                    .font(.subheadline.weight(.medium))
            }
            if let date = item.nextDate, active {
                Text("Next run · " + runDate(date, zone: item.timeZone) + " · " + zoneLabel)
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
            if let lastAt = try? Date(item.lastAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
                Text("Last run · " + runDate(lastAt, zone: item.timeZone))
                    .font(.caption).foregroundStyle(Color.muted)
            }
            if !item.lastResult.isEmpty {
                Text(verbatim: item.lastResult).font(.footnote).foregroundStyle(Color.muted)
            }
            if let last {
                NavigationLink(value: GoalPage.detail(last.id)) {
                    Label(pending ? "Continue current run" : "View latest run", systemImage: "checklist")
                        .font(.subheadline.weight(.semibold))
                }
            }
            Divider()
            HStack {
                if item.status != "finished" {
                    Button {
                        let operation: ScheduleOperation = active ? .pause : .resume
                        Task { await workspace.schedule(.update(operation, id: item.id)) }
                    } label: {
                        Label(active ? "Pause" : "Resume", systemImage: active ? "pause" : "play")
                    }
                }
                Button("Run now") { confirming = .run }.disabled(pending)
                Spacer()
                Button(role: .destructive) { confirming = .remove } label: {
                    Label("Delete schedule", systemImage: "trash").labelStyle(.iconOnly)
                }
            }
            .buttonStyle(.bordered).buttonBorderShape(.capsule).disabled(busy)
            if !active && pending {
                Text("Pausing a schedule leaves the current run in progress.")
                    .font(.caption).foregroundStyle(Color.muted)
            }
        }
        .card()
        .confirmationDialog(confirming == .run ? "Run this goal now?" : "Delete this schedule?",
                            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible, presenting: confirming) { operation in
            Button(operation == .run ? "Run now" : "Delete schedule", role: operation == .remove ? .destructive : nil) {
                Task { await workspace.schedule(.update(operation, id: item.id)) }
            }
        } message: { op in
            Text(op == .run ? "Writing and eligible routines on your devices start automatically. Other accounts must approve each action."
                            : "This stops future runs. Existing goals and runs stay in place.")
        }
    }
}

struct ScheduleEditor: View {
    let workspace: Workspace
    let id: String
    let created: () -> Void
    @State private var name = ""
    @State private var date = Calendar.current.date(bySetting: .second, value: 0, of: Date.now.addingTimeInterval(600)) ?? Date.now.addingTimeInterval(600)
    @State private var cadence = Cadence.daily
    @State private var minutes = "60"
    @State private var zone = TimeZone.current.identifier
    @State private var choosingZone = false
    @State private var confirm = false
    @State private var visible = false

    private var goal: Goal? { workspace.goals.first { $0.id == id } }
    private var cleanedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var length: Int { Int(minutes) ?? 0 }
    private var validation: String? {
        if cleanedName.utf16.count > 60 { return "Choose a name up to 60 characters." }
        if date <= .now { return "Choose a time in the future." }
        if cadence == .interval && !(5...10080).contains(length) { return "Choose an interval from 5 to 10,080 minutes." }
        if cadence == .weekdays {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: zone) ?? .current
            if [1, 7].contains(calendar.component(.weekday, from: date)) { return "Choose a weekday for the first run." }
        }
        return nil
    }

    var body: some View {
        ScrollView {
            if let goal, goal.schedulable {
                VStack(alignment: .leading, spacing: 18) {
                    timing
                    Text("What will run").font(.headline)
                    VStack(alignment: .leading, spacing: 14) {
                        if goal.mode == "write" {
                            Text(verbatim: goal.brief).textSelection(.enabled)
                            Divider()
                        }
                        ForEach(goal.steps.indices, id: \.self) { index in
                            let step = goal.steps[index]
                            HStack(alignment: .top, spacing: 12) {
                                Text("\(index + 1)").font(.caption.bold()).foregroundStyle(Color.lagoon)
                                    .frame(width: 25, height: 25).background(Color.foam, in: Circle())
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(verbatim: step.title).font(.subheadline.weight(.semibold))
                                    if goal.mode == "routine" {
                                        Text(workspace.label(step.target ?? goal.target))
                                            .font(.footnote).foregroundStyle(Color.muted)
                                    }
                                }
                            }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).card()
                    Text(goal.mode == "write"
                         ? "Keep the coordinator running. Writing runs automatically and the draft appears in Goals."
                         : "Keep the coordinator running. Eligible routines run automatically on your devices. Shared devices require approval.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                    if let validation {
                        Text(validation).font(.footnote).foregroundStyle(Color.red)
                    }
                    Button {
                        confirm = true
                    } label: {
                        Text("Create schedule").font(.headline).frame(maxWidth: .infinity, minHeight: 40)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                        .disabled(cleanedName.isEmpty || validation != nil || workspace.working || !workspace.online)
                }.padding(20)
            } else {
                ContentUnavailableView("Goal unavailable", systemImage: "calendar.badge.exclamationmark",
                                       description: Text("Choose a goal that’s ready to start, ready for review or complete."))
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color.canvas)
        .navigationTitle("New schedule")
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .sheet(isPresented: $choosingZone) { ZonePicker(selection: $zone) }
        .confirmationDialog("Schedule “\(cleanedName)”?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Confirm schedule") {
                guard !cleanedName.isEmpty, validation == nil, goal?.schedulable == true else { return }
                let draft = ScheduleDraft(name: cleanedName, goalID: id, firstAt: date,
                                          cadence: cadence, minutes: length, zone: zone)
                Task {
                    if await workspace.schedule(.create(draft)), visible { created() }
                }
            }
        } message: {
            Text(frequency(cadence, minutes: length) + " · " + runDate(date, zone: zone) + " · " + zone)
        }
    }

    private var timing: some View {
        VStack(alignment: .leading, spacing: 14) {
            TextField("Schedule name", text: $name).font(.headline)
            Divider()
            HStack {
                Text("Repeat")
                Spacer()
                Picker("Repeat", selection: $cadence) {
                    ForEach(Cadence.allCases, id: \.self) { Text($0.title).tag($0) }
                }.labelsHidden().pickerStyle(.menu)
            }
            if cadence == .interval {
                HStack {
                    Text("Every")
                    TextField("60", text: $minutes).keyboardType(.numberPad)
                        .multilineTextAlignment(.trailing).textFieldStyle(.roundedBorder)
                    Text("minutes")
                }
            }
            DatePicker("First run", selection: $date, displayedComponents: [.date,.hourAndMinute])
                .environment(\.timeZone, TimeZone(identifier: zone) ?? .current)
            Button { choosingZone = true } label: {
                HStack {
                    Label(zone.replacingOccurrences(of: "_", with: " "), systemImage: "globe")
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption)
                }.font(.subheadline)
            }
        }.card()
    }
}

private struct ZonePicker: View {
    @Binding var selection: String
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List(TimeZone.knownTimeZoneIdentifiers.filter {
                query.isEmpty || $0.replacingOccurrences(of: "_", with: " ").localizedCaseInsensitiveContains(query)
            }, id: \.self) { identifier in
                Button {
                    selection = identifier
                    dismiss()
                } label: {
                    HStack {
                        Text(identifier.replacingOccurrences(of: "_", with: " "))
                        Spacer()
                        if selection == identifier { Image(systemName: "checkmark") }
                    }
                }
            }
            .searchable(text: $query, prompt: "City or region")
            .navigationTitle("Time zone")
            .toolbar { Button("Cancel") { dismiss() } }
        }
    }
}
