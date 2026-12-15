import AppKit
import Darwin
import Security

private let bundleID = "local.luma.mac"
private let bundlePath = "/Applications/Luma.app"
private let appBinary = bundlePath + "/Contents/MacOS/Luma"
private let nodeBinary = bundlePath + "/Contents/Resources/node"
private let hubPort: UInt16 = 9043
private let fm = FileManager.default
private let state = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/LumaLogin")
private var now: Double { ProcessInfo.processInfo.systemUptime }

// Record process identity without reading arguments, environment, profile data
// or authentication material. PID alone is not a stable process identity.
private struct Identity: Equatable {
    let pid: pid_t
    let start: UInt64
    let path: String

    init?(_ pid: pid_t, parent: pid_t? = nil) {
        guard pid > 1 else { return nil }
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.stride)
        var buffer = [CChar](repeating: 0, count: 4096)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.pbi_uid == getuid(), info.pbi_pid == pid,
              parent == nil || parent == pid_t(info.pbi_ppid),
              proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
        self.pid = pid
        start = info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
        path = String(cString: buffer)
    }
}

private func listens(_ pid: pid_t, on port: UInt16) -> Bool {
    var fds = [proc_fdinfo](repeating: proc_fdinfo(), count: 2048)
    let count = fds.withUnsafeMutableBytes {
        proc_pidinfo(pid, PROC_PIDLISTFDS, 0, $0.baseAddress, Int32($0.count))
    }
    guard count > 0 else { return false }
    for fd in fds.prefix(Int(count) / MemoryLayout<proc_fdinfo>.stride)
        where fd.proc_fdtype == PROX_FDTYPE_SOCKET {
        var info = socket_fdinfo()
        let size = Int32(MemoryLayout<socket_fdinfo>.stride)
        guard proc_pidfdinfo(pid, fd.proc_fd, PROC_PIDFDSOCKETINFO, &info, size) == size,
              info.psi.soi_kind == SOCKINFO_TCP, info.psi.soi_family == AF_INET else { continue }
        let tcp = info.psi.soi_proto.pri_tcp
        if tcp.tcpsi_state == TSI_S_LISTEN,
           tcp.tcpsi_ini.insi_laddr.ina_46.i46a_addr4.s_addr == inet_addr("127.0.0.1"),
           tcp.tcpsi_ini.insi_lport == Int32(port.bigEndian) { return true }
    }
    return false
}

private func childListener(_ app: Identity, executable: String, port: UInt16) -> Identity? {
    guard Identity(app.pid) == app else { return nil }
    var pids = [pid_t](repeating: 0, count: 64)
    let result = pids.withUnsafeMutableBytes { proc_listchildpids(app.pid, $0.baseAddress, Int32($0.count)) }
    guard result > 0 else { return nil }
    for pid in pids where pid > 1 {
        if let child = Identity(pid, parent: app.pid), child.path == executable, listens(pid, on: port),
           Identity(pid, parent: app.pid) == child { return child }
    }
    return nil
}

// A bind probe never sends requests to an unrecognized service.
private func loopback(_ port: UInt16) -> Int32 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return -1 }
    var enabled: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &enabled, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let result = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    if result == 0 { return fd }
    close(fd)
    return -1
}

private func portAvailable(_ port: UInt16) -> Bool {
    let fd = loopback(port)
    if fd < 0 { return false }
    close(fd)
    return true
}

private final class ExitWatch {
    private let fd = kqueue()

    init?(_ pid: pid_t) {
        var event = kevent64_s()
        event.ident = UInt64(pid)
        event.filter = Int16(EVFILT_PROC)
        event.flags = UInt16(EV_ADD | EV_ONESHOT)
        event.fflags = NOTE_EXIT | UInt32(NOTE_EXITSTATUS)
        guard fd >= 0, kevent64(fd, &event, 1, nil, 0, 0, nil) == 0 else { return nil }
    }

    func abnormalExit() -> Bool? {
        var answer = kevent64_s(), zero = timespec()
        guard kevent64(fd, nil, 0, &answer, 1, 0, &zero) == 1,
              answer.fflags & NOTE_EXIT != 0, answer.fflags & UInt32(NOTE_EXITSTATUS) != 0 else { return nil }
        return answer.data != 0
    }

    deinit { if fd >= 0 { close(fd) } }
}

private final class HealthProbe: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let done = DispatchSemaphore(value: 0)
    private var valid = false

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func accepts(_ status: Int, _ instance: String?, _ data: Data) -> Bool {
        struct Health: Decodable { let ok: Bool }
        return status == 200 && UUID(uuidString: instance ?? "") != nil &&
            data.count < 1024 && (try? JSONDecoder().decode(Health.self, from: data))?.ok == true
    }

    func run() -> Bool {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 2.5
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let url = URL(string: "http://127.0.0.1:9043/health")!
        session.dataTask(with: url) { data, response, error in
            defer { self.done.signal() }
            guard error == nil, let response = response as? HTTPURLResponse, response.url == url,
                  let data else { return }
            self.valid = Self.accepts(response.statusCode, response.value(forHTTPHeaderField: "X-Luma-Instance"), data)
        }.resume()
        return done.wait(timeout: .now() + 3) == .success && valid
    }
}

// A normal Quit suppresses recovery only for the current login, including if
// launchd has to restart this helper. Boot time also distinguishes reboots.
private func loginSession() -> String? {
    var session = SecuritySessionId(), boot = timeval(), size = MemoryLayout<timeval>.size
    guard SessionGetInfo(callerSecuritySession, &session, nil) == errSecSuccess,
          sysctlbyname("kern.boottime", &boot, &size, nil, 0) == 0 else { return nil }
    return "\(boot.tv_sec)-\(session)"
}

private struct Policy {
    var wanted = true
    var failures = 0
    var instability = 0
    var stableSince: Double?
    var launchAfter = 0.0

    mutating func trouble(_ time: Double) {
        instability = min(instability + 1, 6)
        launchAfter = time + [0, 3, 8, 20, 60, 150, 300][instability]
        stableSince = nil
        failures = 0
    }

    mutating func exited(crashed: Bool, recovering: Bool, at time: Double) {
        wanted = crashed || recovering
        if wanted { trouble(time) }
    }

    mutating func check(healthy: Bool, at time: Double) -> Bool {
        if healthy {
            failures = 0
            if stableSince == nil { stableSince = time }
            if time - (stableSince ?? time) >= 90 { instability = 0 }
        } else {
            stableSince = nil
            failures += 1
        }
        return failures >= 3
    }
}

@MainActor
private final class Supervisor: NSObject {
    private let quitFile = state.appendingPathComponent("quit-session")
    private let session = loginSession()
    private var policy = Policy()
    private var watched: Identity?
    private var watcher: ExitWatch?
    private var recoverAt: Double?
    private var nextProbe = 0.0
    private var lastChild: Identity?
    private var orphanGrace: Double?
    private var sentTerm = false
    private var lastStatus = ""

    private func report(_ name: String) {
        if name == lastStatus { return }
        do {
            try (name + "\n").write(to: state.appendingPathComponent("status"), atomically: true, encoding: .utf8)
            lastStatus = name
        } catch {}
    }

    func run() {
        if let session, (try? String(contentsOf: quitFile, encoding: .utf8)) == session {
            policy.wanted = false
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(launched), name: NSWorkspace.didLaunchApplicationNotification, object: nil)
        let timer = Timer(timeInterval: 2, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        timer.tolerance = 0.4
        RunLoop.main.add(timer, forMode: .common)
        tick()
        RunLoop.main.run()
    }

    @objc private func launched(_ note: Notification) {
        guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
              app.bundleIdentifier == bundleID else { return }
        tick()
    }

    private func didExit(_ abnormal: Bool) {
        policy.exited(crashed: abnormal, recovering: recoverAt != nil, at: now)
        if !policy.wanted, let session {
            try? session.write(to: quitFile, atomically: true, encoding: .utf8)
        }
        orphanGrace = now + 8
        sentTerm = false
        watcher = nil
        watched = nil
        recoverAt = nil
    }

    // A wedged child can outlive a crash. Limit cleanup to the exact listener
    // we previously verified, now orphaned, with matching UID, binary and birth.
    private func orphanIsStopping() -> Bool {
        guard let child = lastChild, let deadline = orphanGrace,
              Identity(child.pid, parent: 1) == child, listens(child.pid, on: hubPort) else { return false }
        if now >= deadline, Identity(child.pid, parent: 1) == child {
            kill(child.pid, sentTerm ? SIGKILL : SIGTERM)
            orphanGrace = now + 10
            if sentTerm { lastChild = nil }
            sentTerm = true
        }
        return true
    }

    @objc private func tick() {
        if let process = watched {
            if let abnormal = watcher?.abnormalExit() { didExit(abnormal) }
            else if Identity(process.pid) != process {
                // If the OS withheld exit information, prefer respecting Quit.
                didExit(watcher?.abnormalExit() ?? false)
            }
        }

        let copies = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .filter { !$0.isTerminated }
        if copies.isEmpty {
            if watched != nil { return }
            guard policy.wanted else { report("quit"); return }
            guard !orphanIsStopping() else { report("stopping"); return }
            guard now >= policy.launchAfter else { report("waiting"); return }
            start()
            return
        }
        guard copies.count == 1, let app = copies.first, app.bundleURL?.path == bundlePath,
              let process = Identity(app.processIdentifier), process.path == appBinary else {
            report("other-copy")
            return
        }
        if watched == nil {
            watcher = ExitWatch(process.pid)
            watched = process
            lastChild = nil
            orphanGrace = nil
            nextProbe = now + 3
            policy.wanted = true
            policy.failures = 0
            policy.stableSince = nil
            try? fm.removeItem(at: quitFile)
            report("checking")
        }
        guard process == watched, now >= nextProbe else { return }
        nextProbe = now + 10
        let child = childListener(process, executable: nodeBinary, port: hubPort)
        if let child { lastChild = child }
        if child == nil && !portAvailable(hubPort) {
            // A different or unverifiable listener is never probed or stopped.
            policy.failures = 0
            report("conflict")
            return
        }
        let healthy = child != nil && HealthProbe().run()
        guard Identity(process.pid) == process, !app.isTerminated else { return }
        if healthy {
            recoverAt = nil
            _ = policy.check(healthy: true, at: now)
            report(watcher == nil ? "limited" : "healthy")
            return
        }
        if let deadline = recoverAt {
            guard now >= deadline else { return }
            if safeToStop(process, app) {
                _ = app.forceTerminate()
                recoverAt = now + 20
            }
        } else if policy.check(healthy: false, at: now), safeToStop(process, app) {
            recoverAt = now + 15
            report("stopping")
            _ = app.terminate()
        } else {
            report("checking")
        }
    }

    private func safeToStop(_ process: Identity, _ app: NSRunningApplication) -> Bool {
        let copies = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        guard copies.count == 1, copies.first?.processIdentifier == process.pid,
              !app.isTerminated, app.bundleURL?.path == bundlePath, Identity(process.pid) == process else { return false }
        return childListener(process, executable: nodeBinary, port: hubPort) != nil || portAvailable(hubPort)
    }

    private func start() {
        let url = URL(fileURLWithPath: bundlePath, isDirectory: true)
        guard url.resolvingSymlinksInPath().path == bundlePath,
              Bundle(url: url)?.bundleIdentifier == bundleID,
              fm.isExecutableFile(atPath: appBinary), fm.isExecutableFile(atPath: nodeBinary) else {
            policy.launchAfter = now + 30
            report("missing")
            return
        }
        guard portAvailable(hubPort) else {
            policy.launchAfter = now + 10
            report("conflict")
            return
        }
        report("starting")
        policy.launchAfter = now + 30
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = false
        configuration.promptsUserIfNeeded = false
        NSWorkspace.shared.openApplication(at: url, configuration: configuration) { [weak self] app, _ in
            Task { @MainActor in
                guard let self, self.watched == nil, self.policy.wanted else { return }
                if app == nil {
                    self.policy.trouble(now)
                    self.policy.launchAfter = max(self.policy.launchAfter, now + 30)
                    self.report("launch-error")
                } else { self.tick() }
            }
        }
    }
}

// The test listener binds a kernel-assigned loopback port for its parent.
// No calls to Launch Services, launchctl, the installed app or its data.
private func fixture() -> Never {
    let fd = loopback(0)
    guard fd >= 0, listen(fd, 1) == 0 else { exit(2) }
    var address = sockaddr_in(), size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let code = withUnsafeMutablePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &size) }
    }
    guard code == 0 else { exit(3) }
    FileHandle.standardOutput.write(Data(String(UInt16(bigEndian: address.sin_port)).utf8))
    _ = FileHandle.standardInput.readData(ofLength: 1)
    close(fd)
    exit(0)
}

private func tests() throws {
    var policy = Policy()
    policy.exited(crashed: false, recovering: false, at: 0)
    precondition(!policy.wanted)
    policy.exited(crashed: true, recovering: false, at: 0)
    precondition(policy.wanted && policy.launchAfter == 3)
    policy.exited(crashed: false, recovering: true, at: 5)
    precondition(policy.wanted && policy.launchAfter == 13)
    for _ in 0..<20 { policy.trouble(0) }
    precondition(policy.launchAfter == 300)
    for t in [0.0, 10.0] { precondition(!policy.check(healthy: false, at: t)) }
    precondition(!policy.check(healthy: true, at: 20))
    precondition(!policy.check(healthy: true, at: 120))
    precondition(policy.instability == 0)
    for t in [130.0, 140.0] { precondition(!policy.check(healthy: false, at: t)) }
    precondition(policy.check(healthy: false, at: 150))
    let uuid = UUID().uuidString, payload = Data(#"{"ok":true}"#.utf8)
    precondition(HealthProbe.accepts(200, uuid, payload))
    precondition(!HealthProbe.accepts(200, nil, payload))
    precondition(!HealthProbe.accepts(302, uuid, payload))
    precondition(!HealthProbe.accepts(200, uuid, Data()))
    precondition(!HealthProbe.accepts(200, uuid, Data(#"{"ok":false}"#.utf8)))

    let parent = Identity(getpid())!
    for crash in [false, true] {
        let child = Process(), input = Pipe(), output = Pipe()
        child.executableURL = URL(fileURLWithPath: parent.path)
        child.arguments = ["--fixture"]
        child.standardInput = input
        child.standardOutput = output
        try child.run()
        let pid = child.processIdentifier
        let watcher = ExitWatch(pid)!
        let bytes = output.fileHandleForReading.availableData
        let port = UInt16(String(decoding: bytes, as: UTF8.self))!
        precondition(!portAvailable(port))
        precondition(childListener(parent, executable: parent.path, port: port)?.pid == pid)
        precondition(childListener(parent, executable: "not-our-child", port: port) == nil)
        precondition(watcher.abnormalExit() == nil)
        if crash { child.terminate() }
        else { try input.fileHandleForWriting.close() }
        child.waitUntilExit()
        precondition(watcher.abnormalExit() == crash)
        precondition(portAvailable(port))
    }
    print("Passed isolated listener ownership, exit status, health response and recovery policy checks.")
}

@main @MainActor
private struct LumaLogin {
    static func main() throws {
        umask(0o077)
        switch CommandLine.arguments.dropFirst().first {
        case "--fixture": fixture()
        case "--test": try tests()
        case "--watch": Supervisor().run()
        default: exit(64)
        }
    }
}
