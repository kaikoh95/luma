import Foundation

/// The preference survives a relaunch. The activity itself always requires a
/// fresh sample from this process's coordinator, even after a restart.
@MainActor
final class AgentActivity {
    typealias Begin = (ProcessInfo.ActivityOptions, String) -> () -> Void
    private let begin: Begin
    private let lifetime: Duration
    private var deadline: ContinuousClock.Instant?
    private var expiry: Task<Void, Never>?
    private var release: (() -> Void)?
    private(set) var enabled: Bool
    private(set) var summary = "Agent status unavailable"
    private(set) var hasWork = false
    var keepingAwake: Bool { release != nil }
    var changed: (() -> Void)?

    init(enabled: Bool = false, lifetime: Duration = .seconds(12), begin: @escaping Begin) {
        self.enabled = enabled
        self.lifetime = lifetime
        self.begin = begin
    }

    deinit {
        expiry?.cancel()
        release?()
    }

    func setEnabled(_ value: Bool) {
        enabled = value
        reconcile()
    }

    // A request may have been suspended during sleep. Measure freshness
    // from the start of the request, using a clock that advances during sleep.
    func observe(_ status: Hub.Status?, requestedAt: ContinuousClock.Instant = .now) {
        guard let status else { return clear() }
        let until = requestedAt.advanced(by: lifetime)
        guard until > .now else { return clear() }
        deadline = until
        summary = "Agent · \(status.working) active · \(status.waiting) waiting"
        working = status.working > 0
        hasWork = working || status.waiting > 0
        expiry?.cancel()
        expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(until: until, clock: .continuous) }
            catch { return }
            guard !Task.isCancelled, self?.deadline == until else { return }
            self?.clear()
        }
        reconcile()
    }

    func clear() {
        expiry?.cancel()
        expiry = nil
        deadline = nil
        working = false
        hasWork = false
        summary = "Agent status unavailable"
        reconcile()
    }

    private var working = false
    private func reconcile() {
        if let deadline, deadline <= .now { return clear() }
        if enabled && working {
            if release == nil {
                release = begin([.idleSystemSleepDisabled], "Luma is running an Agent task")
            }
        } else if let end = release {
            release = nil
            end()
        }
        changed?()
    }
}
