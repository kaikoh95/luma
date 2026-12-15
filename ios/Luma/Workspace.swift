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
    private(set) var timers: [Countdown] = []
    var issue: String?
    var target = "mac"
    var draft = ""
    var focusTrigger = 0

    private var hub: Hub?
    private var revision = 0
    private var refreshing = false
    private var storageAvailable = false
    private let notifications = TimerNotifications()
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

    private func connect(_ saved: Connection) {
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
        revision += 1
        connection = nil
        snapshot = nil
        hub = nil
        online = false
        draft = ""
        reply = ""
        chatID = UUID()
        target = "mac"
        do {
            try Vault.clear()
            if storageAvailable { try local.commit { $0.receipts.removeAll() } }
        } catch { issue = error.localizedDescription }
    }

    private func accept(_ state: Snapshot) {
        if snapshot == nil, target == "mac", state.devices.first(where: { $0.id == target })?.shared == true {
            target = state.me
        }
        online = true
        snapshot = state
        target = state.target(orSelf: target)
    }

    private func handle(_ error: Error) {
        if error is Hub.Unauthorized {
            issue = LumaError.revoked.localizedDescription
            forget()
        } else if error is URLError {
            online = false
            issue = "Couldn’t reach the hub. Check the Mac’s address and your Wi-Fi or Tailscale connection."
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
            let state = try await hub.state()
            guard revision == start, !working else { return }
            guard state.me == connection.id else { throw LumaError("This Mac returned a different device ID.") }
            accept(state)
            // Retry delivery of receipts only. A previous execution is never replayed.
            for receipt in local.receipts where receipt.target == state.me {
                guard revision == start, !working else { return }
                if let job = state.jobs.first(where: { $0.id == receipt.id }), job.status == "running" {
                    let update = try await hub.resolve(receipt.id, status: receipt.status, result: receipt.result)
                    guard revision == start, !working else { return }
                    replace(update)
                }
                try local.commit { $0.receipts.removeAll { $0.id == receipt.id } }
            }
        } catch {
            guard revision == start, !Task.isCancelled else { return }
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
        case .enabled: break
        case .share, .delete: guard snapshot?.clipSync == true else { return false }
        }
        revision += 1
        working = true
        do {
            try await hub.clipboard(change)
            switch change {
            case .enabled(let enabled):
                snapshot?.clipSync = enabled
                if !enabled { snapshot?.clips = [] }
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
        guard online, !working, snapshot?.clipSync == true, let hub else { return false }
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
        guard online, !working, snapshot?.clipSync == true, let hub else { return nil }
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
        // The response only acknowledges the operation. The hub calculates the next run.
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

    func newChat() {
        guard !working else { return }
        chatID = UUID()
        reply = ""
        focusTrigger += 1
    }

    func send() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !working, !text.isEmpty, let hub, selected != nil else { return }
        revision += 1
        working = true
        defer { working = false }
        do {
            let response = try await hub.ask(text, target: target, chatID: chatID)
            reply = response.reply
            if let job = response.job { replace(job) }
            if draft.trimmingCharacters(in: .whitespacesAndNewlines) == text { draft = "" }
        } catch { handle(error) }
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

    func approve(_ job: Job) async {
        guard !working, let hub, let connection, job.status == "pending", job.target == connection.id else { return }
        guard storageAvailable else { issue = "Reopen Luma to retry loading local storage."; return }
        revision += 1
        working = true
        defer { working = false }
        do {
            let command = try Command(action: job.action, value: job.value)
            let claim = try await hub.resolve(job.id, status: "running")
            guard claim.isClaim(of: job, by: connection.id) else {
                throw LumaError("The request changed. Nothing was run.")
            }
            replace(claim)
            let receipt: Receipt
            do {
                guard UIApplication.shared.applicationState == .active else {
                    throw LumaError("Keep Luma open while approving a request.")
                }
                let message = try await command.run { value in
                    try local.commit { $0.notes.insert(Note(text: value), at: 0) }
                }
                receipt = Receipt(id: job.id, target: connection.id, status: "done", result: message)
            } catch {
                let message = (error as? LumaError)?.message ?? "iOS couldn’t complete this request."
                receipt = Receipt(id: job.id, target: connection.id, status: "failed", result: message)
            }
            if job.action == "timer" { await refreshTimers() }
            // A link may move Luma to the background before the Mac receives the result.
            do { try local.commit { $0.receipts.append(receipt) } }
            catch { issue = "Couldn’t save this receipt locally. Check the activity feed before trying again." }
            replace(try await hub.resolve(job.id, status: receipt.status, result: receipt.result))
            try local.commit { $0.receipts.removeAll { $0.id == job.id } }
        } catch { handle(error) }
    }

    func removeNotes(at offsets: IndexSet) {
        do { try local.commit { $0.notes.remove(atOffsets: offsets) } }
        catch { issue = error.localizedDescription }
    }
}
