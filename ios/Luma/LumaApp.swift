import SwiftUI

@main
struct LumaApp: App {
    private enum Tab { case workspace, phone }
    @State private var selected: Tab = .workspace
    @State private var workspace = Workspace()
    @State private var route = NavigationPath()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            TabView(selection: $selected) {
                PortalView()
                    .tabItem { Label("Workspace", systemImage: "square.grid.2x2") }
                    .tag(Tab.workspace)
                phone
                    .tabItem { Label("This iPhone", systemImage: "iphone") }
                    .badge(workspace.requests.count)
                    .tag(Tab.phone)
            }
            .tint(.lagoon)
            .alert("Luma", isPresented: Binding(get: { workspace.issue != nil },
                                                set: { if !$0 { workspace.issue = nil } })) {
                Button("OK") { workspace.issue = nil }
            } message: { Text(workspace.issue ?? "") }
            .task(id: phase == .active ? workspace.connection : nil) {
                guard phase == .active, workspace.connection != nil else { return }
                while !Task.isCancelled {
                    await workspace.refreshTimers()
                    await workspace.refresh()
                    do { try await Task.sleep(for: .seconds(workspace.cloud ? 8 : 3)) } catch { return }
                }
            }
            .onChange(of: phase) { _, value in if value != .active { workspace.pauseReporting() } }
            .onChange(of: workspace.connection) { _, value in if value == nil { route = NavigationPath() } }
            .onChange(of: ShortcutDraft.shared.text, initial: true) { _, incoming in
                guard let incoming else { return }
                selected = .phone
                route = NavigationPath()
                if workspace.draft.isEmpty {
                    workspace.draft = incoming
                    workspace.focusTrigger += 1
                } else {
                    workspace.issue = "Your draft is still open. Finish it before preparing a new request."
                }
                ShortcutDraft.shared.text = nil
            }
            .onOpenURL { url in
                guard let link = LumaURL(url, paired: workspace.connection != nil) else { return }
                switch link {
                case .screen(let screen): navigate(to: screen)
                case .widget(let action): handleWidget(action)
                }
            }
        }
    }

    private var phone: some View {
        NavigationStack(path: $route) {
                Group {
                    if workspace.connection == nil { PairingView(workspace: workspace) }
                    else { Home(workspace: workspace, visible: selected == .phone && route.isEmpty) }
                }.background(Color.canvas.ignoresSafeArea())
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            HStack(spacing: 7) { Orb(size: 26); Text("Luma").font(.title3.bold()) }
                        }
                        ToolbarItemGroup(placement: .topBarTrailing) {
                            NavigationLink(value: "notes") { Label("Notes", systemImage: "note.text") }
                            if workspace.connection != nil {
                                if !workspace.cloud {
                                    NavigationLink(value: "clipboard") { Label("Clipboard history", systemImage: "clipboard") }
                                }
                                NavigationLink(value: "devices") { Label("Devices", systemImage: "laptopcomputer.and.iphone") }
                            }
                        }
                    }
                    .navigationBarTitleDisplayMode(.inline)
                    .navigationDestination(for: AccountPage.self) { page in
                        switch page {
                        case .directory: AccountDirectory(workspace: workspace)
                        case .grants(let id): SharePermissions(workspace: workspace, accountID: id)
                        }
                    }
                    .navigationDestination(for: SchedulePage.self) { page in
                        switch page {
                        case .board: ScheduleBoard(workspace: workspace)
                        case .new(let id):
                            ScheduleEditor(workspace: workspace, id: id) {
                                route = NavigationPath()
                                route.append(GoalPage.board)
                                route.append(SchedulePage.board)
                            }
                        }
                    }
                    .navigationDestination(for: GoalPage.self) { page in
                        switch page {
                        case .board: GoalBoard(workspace: workspace)
                        case .new(let clipID):
                            GoalEditor(workspace: workspace, clipID: clipID) { goal in
                                guard !route.isEmpty else { return }
                                route.removeLast()
                                route.append(GoalPage.detail(goal.id))
                            }
                        case .detail(let id): GoalDetail(workspace: workspace, id: id)
                        }
                    }
                    .navigationDestination(for: String.self) { path in
                        if path == "notes" { NotesView(workspace: workspace) }
                        else if path == "usage" { UsageView(workspace: workspace) }
                        else if path == "clipboard" && workspace.cloud {
                            ContentUnavailableView("Direct pairing required", systemImage: "clipboard",
                                description: Text("Luma sync excludes shared clipboard history and attachments. Pair over Wi-Fi or Tailscale to use them."))
                        }
                        else if path == "clipboard" { ClipboardView(workspace: workspace) }
                        else { DevicesView(workspace: workspace) }
                    }
        }.foregroundStyle(Color.ink)
    }

    private func navigate(to screen: LumaURL.Screen) {
        selected = screen == .workspace ? .workspace : .phone
        var path = NavigationPath()
        switch screen {
        case .workspace: return
        case .home: break
        case .notes, .devices, .clipboard, .usage: path.append(screen.rawValue)
        case .goals: path.append(GoalPage.board)
        case .schedules:
            path.append(GoalPage.board)
            path.append(SchedulePage.board)
        case .accounts: path.append(AccountPage.directory)
        }
        route = path
    }

    private func handleWidget(_ action: LumaURL.Widget) {
        navigate(to: .home)
        guard action != .inbox else { return }
        if workspace.draft.isEmpty {
            if action == .timer { workspace.draft = "Set a 5 minute timer" }
            if action == .note { workspace.draft = "Note " }
            if let connection = workspace.connection, action != .compose { workspace.target = connection.id }
        }
        workspace.focusTrigger += 1
    }
}
