import Observation
import SwiftUI
import UserNotifications
import UIKit

struct Countdown: Identifiable {
    let id: String
    let end: Date
}

@MainActor @Observable
final class Workspace {
    private(set) var connection: Connection?
    private(set) var snapshot: Snapshot?
    private(set) var local = LocalStore()
    private(set) var working = false
    private(set) var online = false
    private(set) var reply = ""
    private(set) var chatID = UUID()
    private(set) var mode = ChatMode()
    private var displayed: ChatSession?
    private var unconfirmedDraft: (turn: UUID, text: String)?
    var chats: [ChatSession] { snapshot?.chatSessions ?? [] }
    var chat: ChatSession? { chats.first { $0.chatId == chatID } }
    private(set) var timers: [Countdown] = []
    var issue: String?
    var target = "mac"
    var draft = ""
    var focusTrigger = 0

    let previews = PhonePreviews()
    let screen = PhoneScreen()
    let copied = CopiedItems()
    var clipboardAvailable: Bool { !cloud || snapshot?.clipSyncV1 == true }
    var filesAvailable: Bool { !cloud || snapshot?.clipFilesV1 == true }

    func checkPasteboard() {
        guard online, let hub, let snapshot, snapshot.me == connection?.id else { return }
        copied.poll(hub: hub, state: snapshot)
    }

    private var hub: Hub?
    @ObservationIgnored private var resources = ResourceSampler()
    @ObservationIgnored private var reportTask: Task<Void, Never>?
    private var revision = 0
    private var refreshing = false
    @ObservationIgnored private var recovering = Set<UUID>()
    private var storageAvailable = false
    private let notifications = TimerNotifications()
    var cloud: Bool { connection?.cloud == true }
    var autoRun: Bool { connection?.autoRun == true }
    var offers: [PlacementOffer] { snapshot?.pool?.offers ?? [] }
    var schedules: [Schedule] { snapshot?.schedules ?? [] }
    var goals: [Goal] { snapshot?.goals ?? [] }
    var canWrite: Bool { snapshot?.canThink == true }
    var selected: Device? { snapshot?.devices.first { $0.id == target } }
    var requests: [Job] { snapshot?.jobs.filter { $0.status == "pending" && $0.target == connection?.id } ?? [] }
    var history: [Job] { snapshot?.jobs.filter { $0.status != "pending" || $0.target != connection?.id } ?? [] }

    init() {
        ClipExport.clearStaleFiles()
        UNUserNotificationCenter.current().delegate = notifications
        do {
            local = try LocalStore.load()
            storageAvailable = true
            if let saved = try Vault.load() { connect(saved) }
        } catch { issue = error.localizedDescription }
    }

    func label(_ id: String) -> String {
        if id == connection?.id { return "This iPhone" }
        guard let snapshot else { return "Connecting…" }
        return snapshot.devices.first { $0.id == id }?.displayName(selfID: snapshot.me) ?? "Other device"
    }

    func setAutoRun(_ enabled: Bool) {
        guard !working, var saved = connection else { return }
        saved.autoRun = enabled
        do {
            try Vault.save(saved)
            pauseReporting()
            connection = saved
        } catch { issue = error.localizedDescription }
    }

    func pauseReporting() {
        reportTask?.cancel()
        reportTask = nil
    }

    private func connect(_ saved: Connection) {
        screen.stop()
        previews.configure(for: saved.id)
        copied.configure(for: saved.id)
        pauseReporting()
        if saved.id != connection?.id {
            resources = ResourceSampler()
            mode = ChatMode()
            if let choice = local.chat, choice.sender == saved.id { chatID = choice.id }
        }
        revision += 1
        snapshot = nil
        online = false
        connection = saved
        hub = Hub(saved)
    }

    func pair(_ invitation: Invitation, name: String) async {
        guard !working, connection == nil else { return }
        working = true
        defer { working = false }
        do {
            let saved = try await Hub.pair(invitation, name: name)
            do { try Vault.save(saved) }
            catch {
                try? await Hub(saved).unpair()
                throw error
            }
            connect(saved)
        } catch is URLError {
            issue = invitation.cloud
                ? "Couldn’t reach Luma sync. Check your internet connection and try a new invitation."
                : "Check your Wi-Fi or Tailscale connection. If you declined Local Network, open Review iPhone access → Open Settings and allow it for Luma."
        } catch { handle(error) }
    }

    func changeAddress(_ host: String) async {
        guard !working, let connection else { return }
        working = true
        defer { working = false }
        do {
            let moved = try connection.moving(to: host)
            let state = try await Hub(moved).state()
            guard state.me == moved.id else { throw LumaError("Couldn’t verify this device.") }
            try Vault.save(moved)
            connect(moved)
            accept(state)
        } catch { handle(error) }
    }

    func unpair() async {
        guard !working, let hub else { return }
        working = true
        defer { working = false }
        do {
            try await hub.unpair()
            forget()
        } catch { handle(error) }
    }

    func forget() {
        screen.stop()
        previews.forget()
        copied.forget()
        pauseReporting()
        resources = ResourceSampler()
        revision += 1
        connection = nil
        snapshot = nil
        hub = nil
        online = false
        draft = ""
        reply = ""
        displayed = nil
        chatID = UUID()
        mode = ChatMode()
        unconfirmedDraft = nil
        target = "mac"
        do {
            try Vault.clear()
            if storageAvailable {
                try local.commit {
                    $0.chat = nil
                    $0.receipts.removeAll()
                    $0.attempted = nil
                }
            }
        } catch { issue = error.localizedDescription }
    }

    private func accept(_ incoming: Snapshot) {
        if incoming.clipSync != true { copied.disable() }
        else if cloud, incoming.clipFilesV1 != true, copied.files { copied.set(.files, false) }
        if !incoming.canShareTaskPreviews { previews.pause() }
        if let hub { screen.refresh(incoming, hub: hub) }
        var state = incoming
        if snapshot?.me == state.me && snapshot?.account?.id == state.account?.id {
            state.preserveProgress(chat)
        }
        if snapshot == nil, target == "mac", state.devices.first(where: { $0.id == target })?.shared == true {
            target = state.me
        }
        if snapshot == nil, let rows = state.chatSessions, draft.isEmpty {
            if local.chat?.sender != state.me, let active = rows.first(where: { $0.active }) {
                chatID = active.chatId
            }
            if let restored = rows.first(where: { $0.chatId == chatID }) {
                target = state.target(orSelf: restored.target)
            }
        }
        if snapshot == nil {
            mode.enter(chatID, in: state, fresh: local.chat?.sender != state.me, carryingDraft: !draft.isEmpty)
        }
        online = true
        snapshot = state
        // A backgrounded request can reach the coordinator even when the
        // initial acknowledgment never reaches this phone.
        if let pending = unconfirmedDraft, chat?.turnId == pending.turn {
            if pending.text == draft {
                mode.choose(chat?.agent != nil, for: chatID)
                draft = ""
            }
            unconfirmedDraft = nil
        }
        if state.chatSessions != nil, chat?.replyIdentity != displayed {
            displayed = nil
            reply = ""
        }
        target = state.target(orSelf: target)
    }

    private func handle(_ error: Error) {
        if error is Hub.Unauthorized {
            issue = LumaError.revoked.localizedDescription
            forget()
        } else if error is URLError {
            online = false
            issue = cloud ? "Luma sync was interrupted. Check activity before sending again."
                : "Couldn’t reach your coordinator. Check its address and your Wi-Fi or Tailscale connection."
        } else {
            issue = error.localizedDescription
        }
    }

    func refreshTimers() async {
        let scheduled = await UNUserNotificationCenter.current().pendingNotificationRequests()
        timers = scheduled.compactMap { request in
            guard let trigger = request.trigger as? UNTimeIntervalNotificationTrigger,
                  let end = request.content.userInfo["endsAt"] as? Double,
                  !trigger.repeats, end > Date.now.timeIntervalSince1970 else { return nil }
            return Countdown(id: request.identifier, end: Date(timeIntervalSince1970: end))
        }.sorted { $0.end < $1.end }
    }

    func cancel(_ timer: Countdown) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [timer.id])
        timers.removeAll { $0.id == timer.id }
    }

    func refresh() async {
        guard !working, !refreshing, let hub, let connection else { return }
        refreshing = true
        defer { refreshing = false }
        let start = revision
        do {
            let includeReport = connection.cloud && online && UIApplication.shared.applicationState == .active
            let state = try await hub.state(report: includeReport ? resources.sample() : nil, autoRun: autoRun)
            guard revision == start, !working else { return }
            guard state.me == connection.id else { throw LumaError("The coordinator returned a different device ID.") }
            accept(state)
            if !connection.cloud, !Task.isCancelled, UIApplication.shared.applicationState == .active,
               reportTask == nil, let sample = resources.sample() {
                // A coordinator without resource support can still handle all other requests.
                reportTask = Task(priority: .utility) { [weak self] in
                    guard !Task.isCancelled else { return }
                    try? await hub.reportResources(sample, autoRun: self?.autoRun == true)
                    if !Task.isCancelled { self?.reportTask = nil }
                }
            }
            // Retry delivery of receipts only. A previous execution is never replayed.
            for receipt in local.receipts where !connection.cloud && receipt.target == state.me {
                guard revision == start, !working else { return }
                if let job = state.jobs.first(where: { $0.id == receipt.id }), job.status == "running" {
                    let update = try await hub.resolve(receipt.id, status: receipt.status, result: receipt.result)
                    guard revision == start, !working else { return }
                    replace(update)
                }
                try local.commit { $0.receipts.removeAll { $0.id == receipt.id } }
            }
            if revision == start, !working, storageAvailable, !Task.isCancelled,
               UIApplication.shared.applicationState == .active,
               let job = state.jobs.last(where: { local.attempted?[$0.id] == nil && state.permitsAutoRun($0, enabled: autoRun) }) {
                await approve(job, automatic: true)
            }
            if revision == start, !Task.isCancelled { await recoverChat(on: hub) }
        } catch {
            guard revision == start, !Task.isCancelled else { return }
            screen.stop()
            if error is Hub.Unauthorized { handle(error) }
            else { online = false }
        }
    }

    private func replace(_ job: Job) {
        guard let state = snapshot else { return }
        var jobs = state.jobs
        if let index = jobs.firstIndex(where: { $0.id == job.id }) { jobs[index] = job }
        else { jobs.insert(job, at: 0) }
        snapshot?.jobs = jobs
    }

    @discardableResult
    func updateClipboard(_ change: ClipboardChange) async -> Bool {
        guard !working, online, let hub else { return false }
        switch change {
        case .enabled: guard clipboardAvailable else { return false }
        case .share, .delete: guard snapshot?.clipSync == true else { return false }
        }
        revision += 1
        working = true
        do {
            try await hub.clipboard(change)
            switch change {
            case .enabled(let enabled):
                snapshot?.clipSync = enabled
                if !enabled { copied.disable(); snapshot?.clips = [] }
            case .delete(let id):
                snapshot?.clips?.removeAll { $0.id == id }
            case .share:
                break
            }
            working = false
            await refresh()
            return true
        } catch {
            working = false
            handle(error)
            return false
        }
    }

    func upload(_ file: Attachment) async -> Bool {
        guard filesAvailable, online, !working, snapshot?.clipSync == true, let hub else { return false }
        working = true
        revision += 1
        defer { working = false }
        do {
            let saved = try await hub.upload(file)
            snapshot?.clips?.insert(saved, at: 0)
            return true
        } catch { handle(error); return false }
    }

    func download(_ clip: Clip) async -> Attachment? {
        guard filesAvailable, online, !working, snapshot?.clipSync == true, let hub else { return nil }
        working = true
        revision += 1
        defer { working = false }
        do { return try await hub.download(clip) }
        catch { handle(error); return nil }
    }

    func apply(_ change: GoalChange) async -> Goal? {
        guard !working, online, let hub else { return nil }
        revision += 1
        working = true
        do {
            let goal = try await hub.apply(change)
            var updated = goals
            if case .update(.remove, _) = change { updated.removeAll { $0.id == goal.id } }
            else if let index = updated.firstIndex(where: { $0.id == goal.id }) { updated[index] = goal }
            else { updated.insert(goal, at: 0) }
            snapshot?.goals = updated
            working = false
            await refresh()
            return goal
        } catch {
            working = false
            handle(error)
            return nil
        }
    }

    @discardableResult
    func schedule(_ change: ScheduleChange) async -> Bool {
        guard !working, online, let hub else { return false }
        revision += 1
        working = true
        defer { working = false }
        do {
            try await hub.schedule(change)
        } catch {
            handle(error)
            return false
        }
        // The response only acknowledges the operation. The coordinator calculates the next run.
        do {
            let state = try await hub.state()
            guard state.me == connection?.id else { return false }
            accept(state)
        } catch {
            handle(error)
        }
        return true
    }

    func updateShare(accountID: String, capabilities: Set<String>) async -> Bool {
        guard !working, online, let hub, let state = snapshot, let account = state.account,
              account.id != accountID, state.accounts?.contains(where: { $0.id == accountID }) == true,
              let device = state.devices.first(where: { $0.id == state.me }),
              capabilities.isSubset(of: device.capabilities),
              capabilities.isSubset(of: Command.capabilities) else { return false }
        let grant = DeviceShare(deviceId: state.me, accountId: accountID, capabilities: capabilities.sorted())
        revision += 1
        working = true
        defer { working = false }
        do {
            try await hub.share(grant)
            var shares = state.shares ?? []
            shares.removeAll { $0.deviceId == state.me && $0.accountId == accountID }
            if !capabilities.isEmpty { shares.append(grant) }
            snapshot?.shares = shares
            return true
        } catch {
            handle(error)
            return false
        }
    }

    private func rememberChat() {
        guard storageAvailable, snapshot?.chatSessions != nil, let connection else { return }
        let choice = ChatSelection(sender: connection.id, id: chatID)
        guard local.chat != choice else { return }
        do { try local.commit { $0.chat = choice } }
        catch { issue = "Couldn’t save the selected chat. You can still return to it from Chats." }
    }

    func selectAgent(_ enabled: Bool) {
        guard !working, chat?.active != true, !AgentService.requested(draft),
              !enabled || snapshot?.ownerAgent != nil else { return }
        mode.choose(enabled, for: chatID)
    }

    private func selectChat(_ id: UUID, fresh: Bool = false) {
        revision += 1
        chatID = id
        if let snapshot { mode.enter(id, in: snapshot, fresh: fresh, carryingDraft: !draft.isEmpty) }
        unconfirmedDraft = nil
        displayed = nil
        reply = ""
        rememberChat()
    }

    func newChat() {
        guard !working else { return }
        selectChat(UUID(), fresh: true)
        focusTrigger += 1
    }

    func openChat(_ id: UUID) async {
        guard !working, id != chatID, let turn = chats.first(where: { $0.chatId == id }), let hub else { return }
        selectChat(id)
        if let state = snapshot, draft.isEmpty { target = state.target(orSelf: turn.target) }
        await recoverChat(on: hub)
    }

    private func display(_ turn: ChatSession?, result: Reply?) {
        if let turn {
            guard turn.chatId == chatID else { return }
            var rows = chats
            rows.removeAll { $0.chatId == turn.chatId }
            rows.insert(turn, at: 0)
            snapshot?.chatSessions = rows
        }
        displayed = turn?.replyIdentity
        if turn?.active == true || (turn?.state == "review" && result?.offerId != nil) {
            reply = ""
        } else if let turn, turn.goalId != nil && result?.goal?.state != "planned" {
            reply = turn.detail
        } else if let turn, turn.state == "stopped", result?.offerId != nil {
            reply = turn.detail
        } else {
            reply = result?.offerId == nil ? (result?.reply ?? turn?.detail ?? "") : ""
        }
        if let job = result?.job { replace(job) }
        if let goal = result?.goal {
            var plans = goals
            plans.removeAll { $0.id == goal.id }
            plans.insert(goal, at: 0)
            snapshot?.goals = plans
        }
    }

    struct StreamScope: Equatable {
        let endpoint: ObjectIdentifier
        let sender: String
        let chat, turn: UUID
    }

    var streamScope: StreamScope? {
        guard !working, online, let hub, let connection, connection.supportedOrigin,
              let chat, snapshot?.allowsProgress(chat, sender: connection.id) == true else { return nil }
        return StreamScope(endpoint: ObjectIdentifier(hub), sender: connection.id, chat: chatID, turn: chat.turnId)
    }

    // The visible chat owns this task. A missed or unsupported read falls
    // back to the ordinary state feed without locking any controls.
    func follow(_ scope: StreamScope, show: ([RunEvent]) -> Void) async {
        guard scope == streamScope, let connection, let hub else { return }
        let reader = Hub(progressFor: connection)
        var recent: [RunEvent] = []
        var cursor = 0
        do {
            while !Task.isCancelled, scope == streamScope, let turn = chat {
                let packet = try await reader.watch(turn, after: cursor)
                guard !Task.isCancelled, scope == streamScope, let state = snapshot,
                      let index = chats.firstIndex(where: { $0.chatId == scope.chat && $0.turnId == scope.turn }),
                      let floor = chats[index].agent?.liveCursor else { return }
                let devices = Set(state.devices.map(\.id))
                guard devices.contains(packet.session.target),
                      packet.events.allSatisfy({ $0.target.map(devices.contains) ?? true }) else { return }
                if packet.cursor >= floor {
                    if packet.ended {
                        await recoverChat(on: hub, completed: packet.session)
                        return
                    }
                    if !packet.events.isEmpty {
                        recent = Array((recent + packet.events).suffix(2))
                        snapshot?.chatSessions?[index] = packet.session
                        show(recent)
                    }
                }
                cursor = packet.cursor
                try await Task.sleep(for: .milliseconds(350))
            }
        } catch { /* State refresh handles connection and pairing failures. */ }
    }

    // Watch and refresh can observe completion together. Fetch one reply
    // for the selected turn and never resend the original request.
    private func recoverChat(on hub: Hub, completed: ChatSession? = nil) async {
        guard !working, let current = chat else { return }
        let turn = completed ?? current
        guard turn.turnId == current.turnId, turn.chatId == chatID, turn.replyIdentity != displayed,
              !turn.active, recovering.insert(turn.turnId).inserted else { return }
        defer { recovering.remove(turn.turnId) }
        let start = revision
        do {
            let update = try await hub.session(turn)
            guard revision == start, !working, !Task.isCancelled,
                  chat?.replyIdentity == current.replyIdentity || chat?.replyIdentity == turn.replyIdentity else { return }
            if completed != nil {
                guard let sender = connection?.id, let state = snapshot, state.allowsProgress(current, sender: sender),
                      state.devices.contains(where: { $0.id == update.session.target }) else { return }
            }
            display(update.session, result: update.result)
        } catch {
            guard revision == start, !Task.isCancelled else { return }
            if error is Hub.Unauthorized { handle(error) }
            // Leave the result unread so a later foreground refresh can retry.
        }
    }

    func canPause(_ turn: ChatSession) -> Bool {
        guard let sender = connection?.id, chatID == turn.chatId else { return false }
        return snapshot?.canPause(turn, sender: sender) == true
    }

    func interrupt(_ turn: ChatSession, operation: Hub.Operation) async {
        guard !working, online, let hub, turn.active, chat?.turnId == turn.turnId, chatID == turn.chatId else { return }
        guard operation == .stop || (operation == .pause && canPause(turn)) else {
            issue = "The task moved on. Check its latest progress before pausing."
            return
        }
        revision += 1
        let start = revision
        working = true
        defer { working = false }
        do {
            let update = try await hub.session(turn, operation: operation)
            guard revision == start else { return }
            display(update.session, result: update.result)
        } catch { if revision == start { handle(error) } }
    }

    var checkpoint: AgentCheckpoint? {
        guard online, let sender = connection?.id, let turn = chat,
              displayed == turn.replyIdentity, !reply.isEmpty else { return nil }
        return snapshot?.checkpoint(turn, sender: sender)
    }

    // Only hold an original goal in the review sheet. An ordinary state
    // refresh or a stale sheet must never become a continuation.
    func review(_ scope: AgentCheckpoint) async throws -> ChatStatus {
        guard checkpoint == scope, let hub else { throw AgentCheckpoint.stale }
        let start = revision
        do {
            let status = try await hub.session(scope.turn)
            try Task.checkCancellation()
            guard revision == start, checkpoint == scope, scope.matches(status) else { throw AgentCheckpoint.stale }
            return status
        } catch {
            if revision == start && error is Hub.Unauthorized { handle(error) }
            throw error
        }
    }

    // Use a separate, one-shot submission. The composer, its Chat / Agent
    // selection and the user's current machine belong to their unsent draft.
    func resume(_ scope: AgentCheckpoint, receipt: ChatStatus, text: String) async {
        guard !working, let hub, checkpoint == scope, scope.matches(receipt) else {
            issue = AgentCheckpoint.stale.localizedDescription
            return
        }
        revision += 1
        let start = revision
        working = true
        defer { working = false }
        var sent = false
        do {
            let state = try await hub.state()
            guard revision == start else { return }
            guard state.me == scope.sender, state.account?.id == "owner" else { throw AgentCheckpoint.stale }
            accept(state)
            guard checkpoint == scope, !Task.isCancelled, UIApplication.shared.applicationState == .active else {
                throw AgentCheckpoint.stale
            }
            let request = try mode.request(text, in: state, replacing: receipt.session)
            let turnID = UUID()
            sent = true
            let answer = try await hub.ask(request.text, target: scope.machine.id, chatID: scope.turn.chatId,
                                           turnID: turnID, agent: true, continuing: scope)
            guard revision == start else { return }
            display(answer.session, result: answer)
        } catch {
            guard revision == start else { return }
            if sent && !(error is Hub.Unauthorized) {
                online = false
                issue = "Couldn’t confirm the continuation. Refresh this chat and check Activity before trying again."
            } else { handle(error) }
        }
    }

    func send() async {
        guard chat?.active != true else { return }
        _ = await submit(draft, to: target)
    }

    func steer(_ turn: ChatSession, text: String) async -> Bool {
        guard turn.chatId == chatID, turn.turnId == chat?.turnId, chat?.active == true,
              turn.target == chat?.target, (turn.agent != nil) == (chat?.agent != nil) else { return false }
        return await submit(text, to: turn.target, replacing: turn)
    }

    private func submit(_ input: String, to destination: String, replacing prior: ChatSession? = nil) async -> Bool {
        guard online, !working, let hub, let state = snapshot, state.me == connection?.id,
              state.devices.contains(where: { $0.id == destination }) else { return false }
        let request: (text: String, agent: Bool)
        do { request = try mode.request(input, in: state, replacing: prior) }
        catch { issue = error.localizedDescription; return false }
        let turnID = state.chatSessions == nil ? nil : UUID()
        guard prior == nil || turnID != nil else { return false }
        revision += 1
        let start = revision
        working = true
        defer { working = false }
        if let turnID {
            rememberChat()
            if prior == nil { unconfirmedDraft = (turnID, input) }
        }
        do {
            let response = try await hub.ask(request.text, target: destination, chatID: chatID,
                                             turnID: turnID, previousTurnID: prior?.turnId, agent: request.agent)
            guard revision == start else { return false }
            if draft.isEmpty || (prior == nil && draft == input) { mode.choose(request.agent, for: chatID) }
            display(response.session, result: response)
            if prior == nil {
                unconfirmedDraft = nil
                if draft == input { draft = "" }
            }
            if response.offerId != nil {
                let state = try await hub.state()
                guard revision == start else { return false }
                guard state.me == connection?.id else { throw LumaError("Couldn’t verify this device.") }
                accept(state)
            }
            return true
        } catch {
            if revision == start { handle(error) }
            return false
        }
    }

    func choose(_ offer: PlacementOffer, target: String?, approve: Bool = false) async {
        guard !working, online, let hub, offers.contains(offer) else { return }
        if approve {
            guard target == offer.alternative, snapshot?.allowsApproval(offer) == true else { return }
        }
        if let target {
            guard target == offer.original || target == offer.alternative,
                  snapshot?.devices.contains(where: { $0.id == target && $0.online }) == true else { return }
        }
        revision += 1
        working = true
        do {
            let response = try await hub.choose(offer.id, target: target, approve: approve)
            snapshot?.pool?.offers.removeAll { $0.id == offer.id }
            reply = response?.reply ?? "Request discarded."
            if let job = response?.job { replace(job) }
        } catch { handle(error) }
        working = false
        await refresh()
    }

    func dismiss(_ job: Job) async {
        guard !working, let hub, job.status == "pending" else { return }
        revision += 1
        working = true
        defer { working = false }
        do {
            replace(try await hub.resolve(job.id, status: job.target == connection?.id ? "declined" : "cancelled"))
        } catch { handle(error) }
    }

    func approve(_ job: Job, automatic: Bool = false) async {
        guard !working, let hub, let connection, job.status == "pending", job.target == connection.id else { return }
        guard storageAvailable else { issue = "Reopen Luma to retry loading local storage."; return }
        revision += 1
        working = true
        defer { working = false }
        do {
            let command = try Command(action: job.action, value: job.value)
            if case .askAI = command {
                guard snapshot?.permitsPhoneAI(job) == true, PhoneModel.current == .ready else {
                    throw LumaError("Apple Intelligence is unavailable for this request. Choose your coordinator.")
                }
            }
            if automatic {
                guard let expiry = job.approvedUntil, local.attempted?[job.id] == nil,
                      snapshot?.permitsAutoRun(job, enabled: autoRun) == true else { return }
                // Commit before claiming so even an interrupted request needs manual review on retry.
                let now = Int64(Date.now.timeIntervalSince1970 * 1000)
                try local.commit { store in
                    var attempts = (store.attempted ?? [:]).filter { $0.value > now }
                    attempts[job.id] = expiry
                    store.attempted = attempts
                }
            }
            let claim = try await hub.resolve(job.id, status: "running", approval: automatic ? job.approvedUntil : nil)
            guard claim.isClaim(of: job, by: connection.id) else {
                throw LumaError("The request changed. Nothing was run.")
            }
            replace(claim)
            let receipt: Receipt
            do {
                if case .askAI = command, snapshot?.permitsPhoneAI(claim) != true {
                    throw LumaError("Only the owner can ask Apple Intelligence on this iPhone.")
                }
                guard UIApplication.shared.applicationState == .active else {
                    throw LumaError("Keep Luma open while approving a request.")
                }
                if automatic {
                    guard (job.accountRun == true && job.capacityRun != true || autoRun),
                          claim.accountRun == job.accountRun, claim.capacityRun == job.capacityRun,
                          claim.approvedUntil == job.approvedUntil, claim.approvalCurrent,
                          claim.fromAccountId == job.fromAccountId, claim.fromAccountName == job.fromAccountName else {
                        throw LumaError("Remote approval expired or changed. Nothing was run.")
                    }
                }
                if snapshot?.permitsTaskPreview(claim) == true {
                    previews.begin(id: claim.id, action: claim.action, label: command.label, hub: hub)
                }
                let message = try await command.run(approvedUntil: automatic ? job.approvedUntil : nil,
                                                    accountRun: automatic && job.accountRun == true) { value in
                    try local.commit { $0.notes.insert(Note(text: value), at: 0) }
                }
                receipt = Receipt(id: job.id, target: connection.id, status: "done", result: message)
            } catch {
                let message = (error as? LumaError)?.message ?? "iOS couldn’t complete this request."
                receipt = Receipt(id: job.id, target: connection.id, status: "failed", result: message)
            }
            previews.finish(id: job.id, success: receipt.status == "done")
            if job.action == "timer" { await refreshTimers() }
            // Only direct pairings retry interrupted receipt delivery.
            if !connection.cloud {
                do { try local.commit { $0.receipts.append(receipt) } }
                catch { issue = "Couldn’t save this receipt locally. Check the activity feed before trying again." }
            }
            replace(try await hub.resolve(job.id, status: receipt.status, result: receipt.result))
            if !connection.cloud { try local.commit { $0.receipts.removeAll { $0.id == job.id } } }
        } catch { handle(error) }
    }

    func removeNotes(at offsets: IndexSet) {
        do { try local.commit { $0.notes.remove(atOffsets: offsets) } }
        catch { issue = error.localizedDescription }
    }
}
