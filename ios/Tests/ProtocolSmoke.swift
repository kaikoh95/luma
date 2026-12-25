import Foundation
import ImageIO

@main
struct ProtocolSmoke {
    static func checkChatMode() throws {
        func snapshot(_ preference: String = "", role: String = "owner", enabled: Bool = true) throws -> Snapshot {
            let json = """
            {"self":"phone","devices":[],"jobs":[],"chatSessions":[],
             "account":{"id":"\(role)","role":"\(role)","name":"Fixture"},
             "agent":{"enabled":\(enabled),"name":"Codex agent","external":true\(preference)}}
            """
            return try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        }
        let active = #","startInAgent":true"#
        let legacy = try snapshot(), disabled = try snapshot(active, enabled: false)
        let guest = try snapshot(active, role: "member"), optedOut = try snapshot(#","startInAgent":false"#)
        var state = try snapshot(active)
        precondition(state.ownerAgent?.provider == "Codex agent" && state.ownerAgent?.external == true)
        let id = UUID(), other = UUID()
        let json = """
        {"chatId":"\(id)","turnId":"\(UUID())","state":"running","target":"phone",
         "updatedAt":"2026-01-01T00:00:00Z","detail":"","agent":{"modelLed":true,"rounds":37}}
        """
        let running = try JSONDecoder().decode(ChatSession.self, from: Data(json.utf8))
        precondition(running.agent?.roundLabel == "37 planning rounds")
        var regular = running
        regular.agent = nil
        var mode = ChatMode()
        for old in [legacy, guest, disabled, optedOut] {
            mode.enter(id, in: old, fresh: true, carryingDraft: false)
            precondition(!mode.selected)
        }
        mode.enter(id, in: state, fresh: false, carryingDraft: false)
        precondition(!mode.selected)
        mode.enter(id, in: state, fresh: true, carryingDraft: true)
        precondition(!mode.selected)
        mode.enter(id, in: state, fresh: true, carryingDraft: false)
        let plain = try mode.request("  Calculate six plus seven  ", in: state)
        precondition(plain.agent && plain.text == "Calculate six plus seven")
        precondition((try? mode.request("No silent fallback", in: disabled)) == nil)
        precondition((try? mode.request("No grant", in: guest)) == nil)
        precondition(!mode.usesAgent("Steer", replacing: regular))
        precondition(mode.usesAgent("Agent: New plan", replacing: regular))
        let longPrompt = String(repeating: "🌱", count: 4000)
        precondition((try? mode.request(longPrompt, in: state))?.text == longPrompt)
        state.chatSessions = [regular]
        mode.enter(id, in: state, fresh: false, carryingDraft: false)
        precondition(!mode.selected)
        state.chatSessions = [running]
        mode.enter(id, in: state, fresh: false, carryingDraft: false)
        precondition(mode.selected)
        mode.choose(false, for: id)
        mode.enter(other, in: state, fresh: true, carryingDraft: false)
        precondition(mode.selected)
        mode.enter(id, in: state, fresh: false, carryingDraft: false)
        precondition(!mode.selected)
        let chat = try mode.request("Question", in: state)
        let typed = try mode.request("  AGENT:  Make notes ", in: legacy)
        let steer = try mode.request("Replace", in: state, replacing: running)
        precondition(!chat.agent && typed.agent && typed.text == "Make notes")
        precondition(steer.agent && steer.text == "Replace" && !mode.selected)
        precondition((try? mode.request("Agent: ", in: state)) == nil)
        precondition((try? mode.request("Agent: No grant", in: guest)) == nil)
    }

    static func checkRunUsage() throws {
        // Same chat and turn across snapshots. Counter changes never require a
        // status read, but another turn or a terminal transition still does.
        let chat = UUID(), turn = UUID()
        func read(_ agent: String, phase: String = "running", id: UUID? = nil) throws -> ChatSession {
            let body = """
            {"chatId":"\(chat)","turnId":"\(id ?? turn)","state":"\(phase)","target":"mac",
             "updatedAt":"2026-01-01T00:00:00Z","detail":"","agent":\(agent)}
            """
            return try JSONDecoder().decode(ChatSession.self, from: Data(body.utf8))
        }
        for bad in ["null", "false", "{}", #"{"usage":{"calls":"wrong"}}"#, #"{"usage":{"calls":-1}}"#] {
            let old = try read(bad)
            precondition(old.agent?.usage == nil)
        }
        let initial = try read(#"{"usage":{"calls":0,"cost":0}}"#)
        precondition(initial.agent?.workLabel(active: true) == nil)
        let partialChecks = try read(#"{"checks":{"total":3,"verified":1,"items":[{"detail":"private"}]}}"#)
        precondition(partialChecks.agent?.workLabel(active: true) == "1 of 3 checks verified")
        let single = try read(#"{"checks":{"total":1,"verified":0},"elapsedMs":20}"#, phase: "complete")
        precondition(single.agent?.workLabel(active: false) == "0 of 1 check verified · 20 ms elapsed")
        for bad in ["null", "[]", "true", "{}", #"{"verified":0,"total":0}"#, #"{"verified":-1,"total":1}"#,
                    #"{"total":2,"verified":3}"#, #"{"total":3,"verified":1.5}"#, #"{"total":"3","verified":1}"#] {
            let session = try read("{\"stepCount\":1,\"checks\":\(bad)}")
            precondition(session.agent?.workLabel(active: true) == "1 tool step attempted")
        }
        let long = try read(#"{"stepCount":83,"elapsedMs":3723000,"steps":[{}],"usage":{"calls":2,"ms":308}}"#, phase: "complete")
        precondition(long.agent?.workLabel(active: false) == "83 tool steps attempted · 1 h 2 min elapsed")
        precondition(long.agent?.usage?.modelTime == "308 ms")
        let attempted = try read(#"{"stepCount":1,"rounds":2,"maxSteps":7,"elapsedMs":63400}"#)
        precondition(attempted.agent?.roundLabel == "2 planning rounds")
        precondition(attempted.agent?.workLabel(active: true) == "1 tool step attempted")
        precondition(attempted.agent?.workLabel(active: false) == "1 tool step attempted · 1 min 3 s elapsed")
        let zero = try read(#"{"stepCount":0,"elapsedMs":0}"#)
        precondition(zero.agent?.workLabel(active: false) == "0 tool steps attempted · 0 ms elapsed")
        let invalid = try read(#"{"stepCount":2.5,"elapsedMs":-1,"steps":[{},{}]}"#)
        precondition(invalid.agent?.workLabel(active: false) == nil)
        precondition(initial.agent?.usage?.summary(for: initial) == "No completed calls yet")
        precondition(initial.agent?.usage?.recordedCost(for: initial) == "Pending")
        let local = try read(#"{"usage":{"calls":0,"cost":0}}"#, phase: "complete")
        precondition(local.agent?.usage?.summary(for: local) == "No model calls")
        precondition(local.agent?.usage?.recordedCost(for: local) == local.agent?.usage?.exactCostLabel)
        for state in ["failed", "stopped"] {
            let interrupted = try read(#"{"usage":{"calls":0,"cost":0}}"#, phase: state)
            precondition(interrupted.agent?.usage?.summary(for: interrupted) == "No completed calls recorded")
            precondition(interrupted.agent?.usage?.recordedCost(for: interrupted) == "Unknown")
        }
        let offline = try read(#"{"usage":{"calls":0,"cost":0,"unavailable":1,"external":1,"failed":1,"unpriced":1,"missingUsage":1}}"#, phase: "failed")
        precondition(offline.agent?.usage?[.unavailable] == 1 && offline.agent?.usage?.recordedCost(for: offline) == "Unknown")
        let newer = try read(#"{"autoSteps":true,"rounds":3,"usage":{"calls":3,"measured":1,"external":2,"failed":1,"input":20,"output":3,"cached":8,"cacheWrite":2,"missingUsage":1,"unpriced":1,"cost":0.00123456,"ms":63400}}"#)
        guard let run = newer.agent, let partial = run.usage else { throw LumaError("Missing live usage") }
        precondition(initial != newer && initial.replyIdentity == newer.replyIdentity)
        precondition(run.roundLabel == "3 planning rounds")
        precondition(partial.sourceLabel == "1 reported · 1 estimated · 1 missing")
        precondition(partial.tokenLabel == "≈ 23 tokens + unknown")
        precondition(partial[.failed] == 1 && partial[.cached] == 8 && partial[.cacheWrite] == 2)
        precondition(partial.modelTime == "1 min 3 s" && partial.priced)
        precondition(partial.costLabel.hasPrefix("Est. ") && partial.costLabel.hasSuffix(" + unknown"))
        precondition(partial.exactCostLabel.contains("00123456"))
        let finished = try read(#"{"maxSteps":14,"rounds":1,"usage":{"calls":1,"missingUsage":1,"unpriced":1,"cost":0,"failed":1,"ms":65}}"#, phase: "failed")
        precondition(finished.replyIdentity != newer.replyIdentity)
        precondition(finished.agent?.roundLabel == "1 planning round")
        precondition(finished.agent?.usage?.summary(for: finished) == "Tokens unknown · Cost unknown · 65 ms model time")
        let next = try read(#"{"usage":{"calls":1,"input":1,"output":0,"measured":1,"cost":0.0000000000002,"ms":1400}}"#, id: UUID())
        precondition(next.replyIdentity != newer.replyIdentity)
        precondition(next.agent?.usage?.tokenLabel == "1 token")
        precondition(next.agent?.usage?.costLabel == "Under $0.000001")
        precondition(next.agent?.usage?.exactCostLabel == "Under $0.000000000001")
        precondition(next.agent?.usage?.modelTime.hasSuffix(" s") == true)
        let unknown = try read(#"{"usage":{"calls":1,"input":9223372036854775807,"ms":-8,"output":2}}"#)
        precondition(unknown.agent?.usage?.tokenLabel == "≈ 2 tokens" && unknown.agent?.usage?.costLabel == "Cost unknown")
        precondition(unknown.agent?.usage?.modelTime == "0 ms")
    }

    static func waitFor(_ expected: String, goalID: String, on hub: Hub) async throws -> Goal {
        for _ in 0..<42 {
            let current = try await hub.state().goals?.first { $0.id == goalID }
            if let current, current.state == expected,
               expected != "active" || current.current?.jobId != nil { return current }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw LumaError("Goal did not reach " + expected)
    }

    static func checkProgressPackets() throws {
        let chat = UUID(), id = UUID()
        func turn(_ serial: String, _ state: String = "running", _ key: UUID? = nil) throws -> ChatSession {
            let json = """
            {"chatId":"\(chat)","turnId":"\(key ?? id)","state":"\(state)","target":"mac","detail":"Working",
             "updatedAt":"2026-12-01T10:00:30Z","agent":{"live":true,"serial":\(serial),"startedAt":"2026-12-01T10:00:00.000Z"}}
            """
            return try JSONDecoder().decode(ChatSession.self, from: Data(json.utf8))
        }
        let first = try turn("2"), latest = try turn("4")
        precondition(first.replyIdentity == latest.replyIdentity && first.agent?.startedAt != nil)
        for bad in ["null", "-1", "0.5", "9007199254740992", "\"3\""] {
            let legacy = try turn(bad)
            precondition(legacy.agent?.liveCursor == nil)
        }
        let three = RunEvent(seq: 3, kind: "tool", state: "complete", text: "Save text completed", target: nil)
        let four = RunEvent(seq: 4, kind: "progress", state: "running", text: "Planning step 2", target: nil)
        let packet = RunPacket(session: latest, cursor: 4, ended: false, events: [three, four])
        precondition(packet.valid(for: first, after: 2))
        precondition(!packet.valid(for: first, after: 3))
        let other = try turn("2", "running", UUID())
        precondition(!packet.valid(for: other, after: 2))
        let ahead = try turn("5")
        precondition(!packet.valid(for: ahead, after: 2))
        let empty = RunPacket(session: latest, cursor: 4, ended: false, events: [])
        precondition(empty.valid(for: latest, after: 4))
        precondition(!empty.valid(for: first, after: 2))
        for events in [[four, three], [three, three], [four, four],
                       [RunEvent(seq: 4, kind: "raw", state: "running", text: "Unknown", target: nil)],
                       [RunEvent(seq: 4, kind: "tool", state: "running", text: "Bad\nlabel", target: nil)]] {
            precondition(!RunPacket(session: latest, cursor: 4, ended: false, events: events).valid(for: first, after: 2))
        }
        precondition(!RunPacket(session: latest, cursor: 4, ended: true, events: [four]).valid(for: first, after: 2))
        precondition(!RunPacket(session: latest, cursor: 5, ended: false, events: [four]).valid(for: first, after: 2))
        let body = """
        {"self":"phone","devices":[
          {"id":"phone","name":"Phone","platform":"ios","accountId":"owner","shared":false,"online":true,"capabilities":[]},
          {"id":"mac","name":"Mac","platform":"macos","accountId":"owner","shared":false,"online":true,"capabilities":[]}],
         "account":{"id":"owner","name":"Test","role":"owner"},"agent":{"enabled":true},"jobs":[]}
        """
        var state = try JSONDecoder().decode(Snapshot.self, from: Data(body.utf8))
        state.chatSessions = [first]
        precondition(state.allowsProgress(first, sender: "phone"))
        precondition(!state.allowsProgress(first, sender: "other") && !state.allowsProgress(other, sender: "phone"))
        state.preserveProgress(latest)
        precondition(state.chatSessions == [latest])
        let terminal = try turn("0", "failed")
        state.chatSessions = [terminal]
        state.preserveProgress(latest)
        precondition(state.chatSessions == [terminal])
        state.chatSessions = [other]
        state.preserveProgress(latest)
        precondition(state.chatSessions == [other])
        state.agent = nil
        precondition(!state.allowsProgress(other, sender: "phone"))
    }

    static func checkProgress(hub: Hub, saved: Connection) async throws {
        let chat = UUID(), id = UUID()
        let started = try await hub.ask("Agent: Note private fixture", target: saved.id, chatID: chat, turnID: id)
        guard let turn = started.session, turn.planning, turn.agent?.liveCursor != nil,
              try await hub.state().allowsProgress(turn, sender: saved.id) else { throw LumaError("Missing live Agent turn.") }
        let wrong = Connection(base: saved.base, pin: String(repeating: "1", count: 64), token: saved.token, id: saved.id)
        do {
            _ = try await Hub(progressFor: wrong).watch(turn, after: 0)
            throw LumaError("Incorrect progress certificate accepted.")
        } catch is URLError {}
        let reader = Hub(progressFor: saved)
        let replay = try await reader.watch(turn, after: 0)
        precondition(replay.events.last?.seq == replay.cursor && !replay.events.contains { $0.text.contains("private") })
        let cancel = Task { try await reader.watch(turn, after: replay.cursor) }
        try await Task.sleep(for: .milliseconds(80))
        let start = ContinuousClock.now
        cancel.cancel()
        switch await cancel.result {
        case .success: preconditionFailure("Cancelled progress was delivered.")
        case .failure: break
        }
        precondition(start.duration(to: .now) < .seconds(2))
        async let waiting = reader.watch(turn, after: replay.cursor)
        try await Task.sleep(for: .milliseconds(50))
        let stopped = try await hub.session(turn, operation: .stop)
        let update = try await waiting
        precondition(update.ended && update.session.state == "stopped")
        precondition(update.events.last?.kind == "terminal" && update.cursor > replay.cursor)
        precondition(update.session == stopped.session)
        let status = try await hub.session(turn)
        precondition(status.result?.reply == stopped.result?.reply)
        let final = try await hub.state()
        precondition(final.metrics?.current(chat)?.requests == 1 && final.jobs.filter { $0.value == "private fixture" }.count == 1)

        // No prefix on either turn. The replacement keeps Agent mode and
        // neither pending device request is actually run.
        let typed = try await hub.ask("Note first fixture", target: saved.id, chatID: chat, turnID: UUID(), agent: true)
        guard let active = typed.session, active.agent != nil, active.planning else { throw LumaError("Missing Agent mode") }
        let request = try ChatMode().request("Note second fixture", in: final, replacing: active)
        let reply = try await hub.ask(request.text, target: saved.id, chatID: chat, turnID: UUID(),
                                      previousTurnID: active.turnId, agent: request.agent)
        guard let replacement = reply.session, replacement.agent != nil else { throw LumaError("Steer lost Agent mode") }
        let old = try await hub.session(active)
        precondition(old.session.state == "stopped")
        _ = try await hub.session(replacement, operation: .stop)
    }

    static func checkpointData() throws -> [String:Any] {
        let chat = UUID(uuidString: "8f4e0d98-2b9e-4b83-9eb7-b9e1d9c33ab7")!
        let turn = UUID(uuidString: "a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29")!
        let newID = UUID(uuidString: "7427317b-f365-4d8b-93ea-94b3c1fe77f0")!
        let steps = #"[{"title":"Read text","state":"done"}]"#
        func read(_ phase: String, _ flags: String, _ extra: String = "", goal: Bool = true) throws -> ChatStatus {
            let json = """
            {"session":{"chatId":"\(chat)","turnId":"\(turn)","state":"\(phase)","target":"phone",
             "requestedTarget":"mac","updatedAt":"2026-01-01T00:00:00Z","detail":"Fixture",
             "agent":{"goal":\(goal ? #""Private task""# : "null"),"steps":\(steps),\(flags)}\(extra)},"result":{"reply":"Prior work"}}
            """
            return try JSONDecoder().decode(ChatStatus.self, from: Data(json.utf8))
        }
        let fixture = """
        {"self":"phone","devices":[
          {"id":"phone","name":"Phone","platform":"ios","accountId":"owner","shared":false,"online":true,"capabilities":[]},
          {"id":"mac","name":"Desktop","platform":"macos","accountId":"owner","shared":false,"online":true,"capabilities":[]}],
         "account":{"id":"owner","name":"Test","role":"owner"},"agent":{"enabled":true,"runRevision":"fixture"},"jobs":[]}
        """
        func snapshot(_ json: String, _ turn: ChatSession) throws -> Snapshot {
            var state = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
            state.chatSessions = [turn]
            return state
        }
        let paused = try read("stopped", #""paused":true,"resume":true"#)
        precondition(paused.session.title == "Paused" && paused.originalGoal == "Private task")
        precondition(paused.session.agent?.verified == ["Read text"])
        let state = try snapshot(fixture, paused.session)
        guard let scope = state.checkpoint(paused.session, sender: "phone") else { throw LumaError("No checkpoint") }
        precondition(scope.matches(paused) && scope.machine.id == "mac" && scope.previous.id == "phone")
        precondition(state.checkpoint(paused.session, sender: "other") == nil)
        let running = try read("running", #""canPause":true"#)
        let planning = try snapshot(fixture, running.session)
        precondition(planning.canPause(running.session, sender: "phone") && !planning.canPause(running.session, sender: "other"))
        precondition(!planning.canPause(paused.session, sender: "phone"))
        precondition(planning.checkpoint(paused.session, sender: "phone") == nil)
        for old in [try read("waiting", #""canPause":true"#), try read("running", #""canPause":true,"pending":"x""#),
                    try read("running", #""canPause":1"#), try read("stopped", #""resume":true"#),
                    try read("failed", #""resume":false"#), try read("complete", #""resume":true,"pending":"x""#),
                    try read("complete", #""resume":true"#, #","offerId":"x""#)] {
            let sample = try snapshot(fixture, old.session)
            precondition(!sample.canPause(old.session, sender: "phone"))
            precondition(sample.checkpoint(old.session, sender: "phone") == nil && !scope.matches(old))
        }
        for terminal in ["failed","complete"] {
            let eligible = try read(terminal, #""resume":true"#)
            let sample = try snapshot(fixture, eligible.session)
            precondition(sample.checkpoint(eligible.session, sender: "phone") != nil)
        }
        for revoked in [fixture.replacingOccurrences(of: "owner", with: "member"),
                        fixture.replacingOccurrences(of: #""enabled":true"#, with: #""enabled":false"#),
                        fixture.replacingOccurrences(of: #""online":true"#, with: #""online":false"#),
                        fixture.replacingOccurrences(of: #""mac""#, with: #""revoked""#)] {
            let sample = try snapshot(revoked, paused.session)
            precondition(sample.checkpoint(paused.session, sender: "phone") == nil)
        }
        var legacy = state
        legacy.agent?.runRevision = nil
        guard let old = legacy.checkpoint(paused.session, sender: "phone") else { throw LumaError("No legacy checkpoint") }
        precondition(old != scope)
        let oldStatus = try read("stopped", #""paused":true,"resume":true"#, goal: false)
        precondition(old.matches(oldStatus) && !scope.matches(oldStatus))
        let oldRequest = try Hub.askData("Edited follow-up", target: "mac", chatID: chat, turnID: newID, agent: true, continuing: old)
        precondition(oldRequest["agentRevision"] == nil)
        for bad in [try? Hub.askData("x", target: "phone", chatID: chat, turnID: newID, agent: true, continuing: scope),
                    try? Hub.askData("x", target: "mac", chatID: UUID(), turnID: newID, agent: true, continuing: scope),
                    try? Hub.askData("x", target: "mac", chatID: chat, turnID: turn, agent: true, continuing: scope),
                    try? Hub.askData("x", target: "mac", chatID: chat, turnID: newID, agent: false, continuing: scope),
                    try? Hub.askData("x", target: "mac", chatID: chat, turnID: newID, previousTurnID: turn, agent: true, continuing: scope)] {
            precondition(bad == nil)
        }
        return try Hub.askData("Edited follow-up", target: "mac", chatID: chat, turnID: newID, agent: true, continuing: scope)
    }

    static func checkPause(hub: Hub, saved: Connection) async throws {
        let chat = UUID(), task = "List the files and wait to summarize them."
        _ = try await hub.ask(task, target: saved.id, chatID: chat, turnID: UUID(), agent: true)
        var pausable: ChatSession?
        for _ in 0..<30 {
            let state = try await hub.state()
            if let item = state.chatSessions?.first(where: { $0.chatId == chat }), state.canPause(item, sender: saved.id) {
                pausable = item
                break
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        guard let active = pausable else { throw LumaError("No verified work to pause.") }
        let paused = try await hub.session(active, operation: .pause)
        precondition(paused.session.paused && paused.session.resumable && paused.originalGoal == nil)
        let latest = try await hub.state()
        guard let turn = latest.chatSessions?.first(where: { $0.chatId == chat }),
              let scope = latest.checkpoint(turn, sender: saved.id) else { throw LumaError("Missing verified checkpoint.") }
        let status = try await hub.session(turn)
        precondition(scope.matches(status) && status.originalGoal == task && scope.provider.runRevision != nil)
        precondition(latest.metrics?.current(chat)?.requests == 1)
        let id = UUID(), instructions = "Keep the summary brief."
        _ = try await hub.ask(instructions, target: saved.id, chatID: chat, turnID: id, agent: true, continuing: scope)
        for _ in 0..<30 {
            let state = try await hub.state()
            if let result = state.chatSessions?.first(where: { $0.chatId == chat }), result.turnId == id, !result.active {
                let confirmed = try await hub.session(result)
                precondition(confirmed.result?.reply == "Checked the existing result." && result.state == "complete")
                precondition(state.checkpoint(turn, sender: saved.id) == nil && state.metrics?.current(chat)?.requests == 2)
                let stale = try await hub.session(turn)
                precondition(stale.originalGoal == nil && !scope.matches(stale))
                return
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw LumaError("No continuation receipt")
    }

    static func checkSessions(hub: Hub, saved: Connection) async throws {
        let chat = UUID(), original = UUID()
        let started = try await hub.ask("Describe a covered bridge", target: saved.id, chatID: chat, turnID: original)
        guard let planning = started.session, planning.planning, planning.active, started.reply == nil else {
            throw LumaError("Expected a background turn.")
        }
        let again = try await hub.ask("Describe a covered bridge", target: saved.id, chatID: chat, turnID: original)
        precondition(again.session == planning)
        // A fresh client can recover this turn without resending the prompt.
        let reopened = Hub(saved)
        guard let restored = try await reopened.state().chatSessions?.first(where: { $0.chatId == chat }) else {
            throw LumaError("Missing background chat.")
        }
        let status = try await reopened.session(restored)
        precondition(status.session == planning && status.result == nil)
        let replacement = UUID()
        let result = try await reopened.ask("Note replacement only", target: saved.id, chatID: chat,
                                            turnID: replacement, previousTurnID: original)
        guard let waiting = result.session, waiting.state == "waiting", waiting.active,
              let job = result.job, waiting.jobId == job.id, job.status == "pending" else {
            throw LumaError("Expected a single pending replacement.")
        }
        let stale = try await reopened.session(planning)
        precondition(stale.session.state == "stopped" && stale.result?.reply != "A stale answer")
        do {
            _ = try await reopened.ask("Note stale correction", target: saved.id, chatID: chat,
                                       turnID: UUID(), previousTurnID: original)
            preconditionFailure("Replaced the wrong turn.")
        } catch is LumaError {}
        let stopped = try await reopened.session(waiting, operation: .stop)
        precondition(stopped.session.state == "stopped" && !stopped.session.active)
        precondition(stopped.result?.job?.status == "cancelled")
        let latest = try await hub.state()
        precondition(latest.chatSessions?.first(where: { $0.chatId == chat }) == stopped.session)
        precondition(latest.metrics?.current(chat)?.requests == 2)
        precondition(latest.jobs.filter { $0.id == job.id }.count == 1)
        precondition(!latest.jobs.contains { $0.value == "stale correction" })
    }

    static func checkSchedule(hub: Hub, me: String) async throws {
        let goal = try await hub.apply(.create(mode: "routine", brief: "Note schedule test", target: me))
        let draft = ScheduleDraft(name: "Weekly note", goalID: goal.id, firstAt: .now.addingTimeInterval(3600),
                                  cadence: .weekly, minutes: 0, zone: "Asia/Singapore")
        try await hub.schedule(.create(draft))
        guard let item = try await hub.state().schedules?.first else { throw LumaError("No schedule") }
        precondition(item.goalId == goal.id && item.autoRun && item.status == "active")
        precondition(item.nextAt == draft.timestamp && item.nextDate != nil)
        try await hub.schedule(.update(.pause, id: item.id))
        let paused = try await hub.state()
        precondition(paused.schedules?.first?.status == "paused")
        try await hub.schedule(.update(.resume, id: item.id))
        try await hub.schedule(.update(.run, id: item.id))
        guard let runID = try await hub.state().schedules?.first?.lastGoalId else {
            throw LumaError("No run ID")
        }
        let active = try await waitFor("active", goalID: runID, on: hub)
        let pending = try await hub.state()
        guard let job = pending.jobs.first(where: { $0.id == active.current?.jobId }) else {
            throw LumaError("Missing scheduled job")
        }
        precondition(job.status == "pending" && job.target == me)
        precondition(pending.permitsAutoRun(job, enabled: false))
        try await hub.schedule(.update(.remove, id: item.id))
        let removed = try await hub.state()
        precondition(removed.schedules?.isEmpty == true && removed.goals?.contains(where: { $0.id == runID }) == true)
        for remove in [runID, goal.id] {
            _ = try await hub.apply(.update(.cancel, id: remove))
            _ = try await hub.apply(.update(.remove, id: remove))
        }
    }

    static func checkGoals(hub: Hub, me: String) async throws {
        let planned = try await hub.apply(.create(mode: "routine", brief: "Note test request", target: me))
        precondition(planned.state == "planned" && planned.steps.count == 1)
        _ = try await hub.apply(.update(.start, id: planned.id))
        let active = try await waitFor("active", goalID: planned.id, on: hub)
        guard let first = active.current?.jobId else { throw LumaError("Expected a device approval") }
        _ = try await hub.resolve(first, status: "declined")
        _ = try await waitFor("blocked", goalID: planned.id, on: hub)
        _ = try await hub.apply(.update(.retry, id: planned.id))
        let retried = try await waitFor("active", goalID: planned.id, on: hub)
        guard let second = retried.current?.jobId, second != first else { throw LumaError("Missing new approval") }
        _ = try await hub.apply(.update(.cancel, id: planned.id))
        _ = try await hub.apply(.update(.remove, id: planned.id))
        let state = try await hub.state()
        precondition(state.jobs.first(where: { $0.id == second })?.status == "cancelled")
        precondition(state.goals?.isEmpty == true && state.canThink == true)

        let writing = try await hub.apply(.create(mode: "write", brief: "Write an invitation", target: me))
        _ = try await hub.apply(.update(.start, id: writing.id))
        let reviewed = try await waitFor("review", goalID: writing.id, on: hub)
        precondition(reviewed.finalDraft == "Meet at eleven")
        let usage = try await hub.state().metrics
        guard let totals = usage?.sessions.first(where: { $0.id == writing.id })?.totals else {
            throw LumaError("Missing usage for the writing goal.")
        }
        precondition(totals.calls == 3 && totals.input > 0 && totals.output > 0 && totals.cost == 0)
        let accepted = try await hub.apply(.update(.accept, id: writing.id))
        precondition(accepted.finished && accepted.state == "complete")
        _ = try await hub.apply(.update(.remove, id: writing.id))
    }

    static func checkAccounts(owner: Hub) async throws {
        let state = try await owner.state()
        guard let mine = state.account, mine.role == "owner",
              let member = state.accounts?.first(where: { $0.role == "member" }) else {
            throw LumaError("Missing account directory")
        }
        for invalid in ["/absolute/a", "../file", "path\\a", "..", ".hidden"] {
            precondition((try? Attachment(name: invalid, data: Data([1]))) == nil)
        }
        precondition((try? Attachment(name: "empty", data: Data())) == nil)
        let png = try Attachment.read(URL(fileURLWithPath: CommandLine.arguments[1]))
        let image = try Attachment(name: "Thé & mint.png", data: png.data)
        let item = try await owner.upload(image)
        precondition(item.kind == "image" && item.mime == "image/png" && item.name == image.name)
        let restored = try await owner.download(item)
        precondition(restored.data == png.data)
        let sample = Data([0, 255, 34, 0, 171])
        let file = try await owner.upload(Attachment(name: "Zip sample.bin", data: sample))
        precondition(file.kind == "file" && file.mime == "application/octet-stream")
        let raw = try await owner.download(file)
        precondition(raw.data == sample)
        FileHandle.standardOutput.write(Data("member-invite\n".utf8))
        guard let line = readLine() else { throw LumaError("No member invitation") }
        let guest = try await Hub.pair(Invitation(line), name: "Second phone")
        let other = Hub(guest)
        let fresh = try await other.state()
        precondition(fresh.account?.id == member.id && fresh.devices.map(\.id) == [guest.id])
        precondition(fresh.target(orSelf: "mac") == guest.id)
        try await other.clipboard(.enabled(true))
        try await owner.share(DeviceShare(deviceId: state.me, accountId: member.id, capabilities: ["timer"]))
        let shared = try await other.state()
        guard let device = shared.devices.first(where: { $0.id == state.me }) else {
            throw LumaError("Shared iPhone unavailable")
        }
        precondition(device.shared == true && device.capabilities == ["timer"])
        precondition(device.displayName(selfID: guest.id).contains(mine.name))
        precondition(shared.clips?.isEmpty == true)
        do {
            _ = try await other.download(item)
            preconditionFailure("Another account received a private attachment")
        } catch is LumaError {}
        try await owner.clipboard(.delete(item.id))
        try await owner.clipboard(.delete(file.id))
        let memberChat = UUID()
        let unsupported = try await other.ask("Note green tea", target: state.me, chatID: memberChat)
        precondition(unsupported.job == nil)
        let ask = try await other.ask("Timer 1 minute", target: state.me, chatID: memberChat)
        let memberUsage = try await other.state().metrics
        precondition(memberUsage?.current(memberChat)?.requests == 2)
        let incoming = try await owner.state()
        precondition(incoming.metrics?.current(memberChat) == nil)
        guard let job = incoming.jobs.first(where: { $0.id == ask.job?.id }) else {
            throw LumaError("Shared request missing")
        }
        precondition(job.status == "pending")
        precondition(!incoming.devices.contains(where: { $0.id == guest.id }))
        precondition(incoming.sender(of: job) == "Test member · Second phone")
        precondition(incoming.grant(to: member.id) == ["timer"])
        try await owner.share(DeviceShare(deviceId: state.me, accountId: member.id, capabilities: []))
        let revoked = try await other.state()
        precondition(revoked.target(orSelf: state.me) == guest.id)
        precondition(revoked.jobs.first(where: { $0.id == job.id })?.status == "cancelled")
        try await other.unpair()
    }

    static func checkNavigation() throws {
        let screens: [String: LumaURL.Screen] = [
            "home": .home, "workspace": .workspace, "notes": .notes, "goals": .goals, "clipboard": .clipboard,
            "devices": .devices, "accounts": .accounts, "schedules": .schedules,
            "settings": .devices, "pair": .devices, "usage": .usage
        ]
        for (name, screen) in screens {
            let link = "luma://open/" + name
            guard let url = URL(string: link) else { throw LumaError("Invalid test link") }
            precondition(LumaURL(url, paired: true) == .screen(screen))
            precondition(LumaURL(url, paired: false) == .screen([.notes, .workspace].contains(screen) ? screen : .home))
            precondition((try? Invitation(link)) == nil)
        }
        let pagesToOpen = ["chat", "chats", "remotes", "remotes/browsers", "remotes/desktops", "remotes/beams",
                           "notes", "notes/new", "goals", "schedules", "workflows", "clipboard", "universes", "advanced",
                           "usage", "settings", "account", "constellation", "history", "install"]
        precondition(Set(LumaURL.WorkspacePage.allCases.map(\.rawValue)) == Set(pagesToOpen))
        for name in pagesToOpen {
            let link = "luma://open/workspace/" + name
            let page = LumaURL.WorkspacePage(rawValue: name)!
            let slug = name.hasPrefix("remotes") ? "remotes/desktops" : name
            precondition(page.url.absoluteString == "https://luma.kaikoh.io/workspace/" + slug)
            precondition(PortalNavigation.destination(page.url) == .workspace)
            precondition((try? Invitation(link)) == nil)
            for paired in [false, true] {
                precondition(LumaURL(URL(string: link)!, paired: paired) == .portal(page))
                for extra in ["/", "/run", "?", "?action=run", "#", "#pair", "%00"] {
                    precondition(LumaURL(URL(string: link + extra)!, paired: paired) == nil)
                }
            }
        }
        for node in ["system", "intelligence", "00000000-0000-4000-8000-000000000101"] {
            let path = "luma://open/workspace/universes/" + node
            precondition(LumaURL(URL(string: path)!, paired: false) == .universeNode(node))
            for extra in ["/", "/run", "?action=run", "#", "%00"] {
                precondition(LumaURL(URL(string: path + extra)!, paired: false) == nil)
            }
        }
        for widget in LumaURL.Widget.allCases {
            let url = URL(string: "lumaquick://" + widget.rawValue)!
            precondition(LumaURL(url, paired: true) == .widget(widget))
            precondition(LumaURL(url, paired: false) == .widget(widget))
        }
        let invalid = [
            "luma://open", "luma://open/", "luma://open/unknown", "luma://open/goals/1",
            "luma://open//notes", "luma://open/notes/", "luma://open/../notes", "luma://open/%6Eotes",
            "luma://open/notes%2F", "luma://open/notes?", "luma://open/notes#", "luma://open/notes#run",
            "luma://open/notes?text=hello", "luma://user@open/notes", "luma://open:80/notes",
            "luma://open.example/notes", "luma://%6Fpen/notes", "luma:///open/notes", "luma:open/notes",
            "luma://open/workspace/", "luma://open/workspace//notes", "luma://open/workspace/../goals",
            "luma://open/workspace/notes/1", "luma://open/workspace/%63hat", "luma://open/workspace/remotes%2Fbrowsers",
            "luma://open/workspace/https://example.test", "luma://open/workspace/clipboard/paste",
            "luma://pair?url=x&code=y", "luma://open/pair?code=y", "luma://open/timer", "luma://open/run",
            "https://open/notes", "lumaquick://note?text=x", "lumaquick://timer/5", "lumaquick://open/home"
        ]
        for link in invalid {
            guard let url = URL(string: link) else { continue }
            for paired in [false, true] {
                precondition(LumaURL(url, paired: paired) == nil, "Unexpected navigation for " + link)
            }
        }
        let relative = URL(string: "goals", relativeTo: URL(string: "luma://open/")!)!
        precondition(LumaURL(relative, paired: true) == nil)
        let pages: [String: PortalNavigation] = [
            "https://luma.kaikoh.io/workspace": .workspace, "https://kaikoh.io/login": .account,
            "https://project.supabase.co/auth/v1/oauth/authorize": .provider,
            "https://project.supabase.co/storage/": .blocked,
            "https://luma.kaikoh.io.example.org": .external, "https://example.org": .external,
            "file:///example": .blocked, "javascript:void(0)": .blocked, "luma://open/notes": .blocked,
            "https://luma.kaikoh.io:8443": .blocked, "http://luma.kaikoh.io": .blocked,
            "https://user@luma.kaikoh.io": .blocked
        ]
        for (address, destination) in pages {
            precondition(PortalNavigation.destination(URL(string: address)) == destination)
        }
    }

    static func checkPhoneModel() throws {
        let ready = PhoneInventory(timers: .settings, reminders: .restricted, model: .ready)
        precondition(ready.model.report == ["apple": true])
        precondition(ready.capabilities.contains("ask_ai") && !Command.shareable.contains("ask_ai"))
        precondition(!ready.capabilities.contains("timer") && !ready.capabilities.contains("reminder"))
        for status in [PhoneModel.unavailable, .disabled, .preparing, .updateRequired] {
            let phone = PhoneInventory(timers: .ask, reminders: .allowed, model: status)
            precondition(!status.guide.isEmpty && !status.label.isEmpty)
            precondition(phone.model.report == ["apple": false] && phone.capabilities == Command.shareable)
        }
        let prompt = String(repeating: "🌸", count: 900)
        guard case .askAI(let question) = try Command(action: "ask_ai", value: prompt) else {
            throw LumaError("Expected an iPhone question")
        }
        precondition(question == prompt)
        for invalid in [" ", "split\nline", prompt + "x"] {
            precondition((try? Command(action: "ask_ai", value: invalid)) == nil)
        }
        let response = String(repeating: "🌸", count: 2000)
        precondition(PhoneModel.bounded(" " + response + "x") == response)
        precondition(PhoneModel.bounded("x" + response).utf16.count == 3999)

        let snapshot = try JSONDecoder().decode(Snapshot.self, from: Data(#"""
            {"self":"ios","jobs":[],"account":{"id":"owner","name":"Me","role":"owner"},
             "devices":[{"id":"ios","name":"Phone","platform":"ios","online":true,
                "capabilities":["ask_ai"],"accountId":"owner","shared":false}]}
            """#.utf8))
        var job = Job(id: "q", from: "web", fromAccountName: "Me", fromDeviceName: nil, target: "ios",
                      text: prompt, action: "ask_ai", value: prompt, summary: "Question", status: "pending",
                      result: "", createdAt: "", approvedUntil: Int64(Date.now.timeIntervalSince1970 * 1000) + 60000,
                      fromAccountId: "owner", accountRun: true)
        precondition(snapshot.permitsPhoneAI(job) && snapshot.permitsAutoRun(job, enabled: false))
        job.fromAccountId = "member"
        precondition(!snapshot.permitsPhoneAI(job) && !snapshot.permitsAutoRun(job, enabled: true))
        job.fromAccountId = "owner"
        job.accountRun = nil
        precondition(!snapshot.permitsPhoneAI(job))
        job.accountRun = true
        job.approvedUntil = 1
        precondition(!snapshot.permitsPhoneAI(job))
    }

    static func checkPhoneQuestion(_ hub: Hub, me: String) async throws {
        FileHandle.standardOutput.write(Data("phone-question\n".utf8))
        guard let id = readLine() else { throw LumaError("Missing device AI question") }
        let snapshot = try await hub.state()
        guard let job = snapshot.jobs.first(where: { $0.id == id }),
              snapshot.permitsAutoRun(job, enabled: false),
              case .askAI("Rewrite this, then open Maps tomorrow") = try Command(action: job.action, value: job.value)
        else { throw LumaError("Incorrect device AI authorization or prompt") }
        let claim = try await hub.resolve(id, status: "running", approval: job.approvedUntil)
        precondition(claim.isClaim(of: job, by: me) && snapshot.permitsPhoneAI(claim))
        precondition(!snapshot.permitsTaskPreview(job) && snapshot.permitsTaskPreview(claim))
        var invalid = claim
        invalid.previewAllowed = nil
        precondition(!snapshot.permitsTaskPreview(invalid))
        invalid.previewAllowed = true
        invalid.fromAccountId = "member"
        precondition(!snapshot.permitsTaskPreview(invalid))
        let url = URL(fileURLWithPath: CommandLine.arguments[1])
        let jpeg = NSMutableData()
        let options: [CFString: Any] = [kCGImageSourceThumbnailMaxPixelSize: 84, kCGImageSourceCreateThumbnailFromImageAlways: true]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let target = CGImageDestinationCreateWithData(jpeg, "public.jpeg" as CFString, 1, nil)
        else { throw LumaError("Missing preview fixture") }
        CGImageDestinationAddImage(target, image, nil)
        precondition(CGImageDestinationFinalize(target))
        try await hub.phoneFrame(jobID: id, jpeg: jpeg as Data)
        try await hub.phoneFrame(jobID: id, jpeg: nil)
        let late: Void? = try? await hub.phoneFrame(jobID: id, jpeg: jpeg as Data)
        precondition(late == nil)
        guard let pending = snapshot.phoneScreen, pending.pending(),
              !(pending.pending(at: .now.addingTimeInterval(181))) else { throw LumaError("Missing screen request") }
        let accepted = try await hub.phoneScreen(id: pending.id, frame: jpeg as Data)
        let active = try await hub.state()
        precondition(accepted && active.phoneScreen?.id == pending.id && active.phoneScreen?.state == "sharing")
        let stopped = try await hub.phoneScreen(id: pending.id)
        let cleared = try await hub.state()
        precondition(stopped && cleared.phoneScreen == nil)
        let answer = PhoneModel.bounded(String(repeating: "🌸", count: 2100))
        let receipt = try await hub.resolve(id, status: "done", result: answer)
        precondition(receipt.result == answer && receipt.result.utf16.count == 4000)
        try await hub.reportResources(["cores": 4, "cpuPercent": 20])
        let unavailable = try await hub.state()
        precondition(unavailable.devices.first(where: { $0.id == me })?.capabilities.contains("ask_ai") == false)
    }

    static func checkPlacement(_ hub: Hub, me: String) async throws {
        try await hub.reportResources(["cores": 4, "cpuPercent": 99])
        for target: String? in [nil, me, "mac"] {
            let response = try await hub.ask("Note choose a device", target: me, chatID: UUID())
            let snapshot = try await hub.state()
            guard response.job == nil, let offer = snapshot.pool?.offers.first, offer.id == response.offerId,
                  offer.original == me, offer.alternative == "mac", offer.deadline > .now else {
                throw LumaError("Expected a placement choice")
            }
            let selected = try await hub.choose(offer.id, target: target)
            if let target {
                guard let job = selected?.job, job.target == target, job.status == "pending" else {
                    throw LumaError("Expected approval on chosen device")
                }
                _ = try await hub.resolve(job.id, status: target == me ? "declined" : "cancelled")
            } else { precondition(selected == nil) }
            let updated = try await hub.state()
            precondition(updated.pool?.offers.isEmpty == true)
        }
    }

    static func checkRemoteApproval(_ hub: Hub, me: String) async throws {
        FileHandle.standardOutput.write(Data("owner-invite\n".utf8))
        guard let line = readLine() else { throw LumaError("No remote approval invitation") }
        let paired = try await Hub.pair(Invitation(line), name: "Desk phone")
        precondition(paired.autoRun != true)
        var enabled = paired
        enabled.autoRun = true
        let restored = try JSONDecoder().decode(Connection.self, from: JSONEncoder().encode(enabled))
        let moved = try restored.moving(to: "127.0.0.1")
        precondition(moved.autoRun == true)
        let other = Hub(paired)
        let available: [String: Double] = ["cores": 4, "cpuPercent": 0]
        for optedIn in [false, true] {
            try await other.reportResources(available, autoRun: optedIn)
            try await hub.reportResources(["cores": 4, "cpuPercent": 99])
            let response = try await hub.ask("Note remote test", target: me, chatID: UUID())
            let snapshot = try await hub.state()
            guard let offer = snapshot.pool?.offers.first, offer.id == response.offerId,
                  offer.alternative == paired.id, snapshot.allowsApproval(offer) == optedIn else {
                throw LumaError("Missing device approval choice")
            }
            let selected = try await hub.choose(offer.id, target: paired.id, approve: optedIn)
            let state = try await other.state()
            guard var job = state.jobs.first(where: { $0.id == selected?.job?.id }) else {
                throw LumaError("Missing phone job")
            }
            precondition(!state.permitsAutoRun(job, enabled: false))
            precondition(state.permitsAutoRun(job, enabled: true) == optedIn)
            if !optedIn {
                _ = try await other.resolve(job.id, status: "declined")
                continue
            }
            precondition(job.capacityRun == true && job.accountRun == true)
            let wrong = Job(id: job.id, from: job.from, fromAccountName: job.fromAccountName,
                            fromDeviceName: job.fromDeviceName, target: job.target, text: job.text,
                            action: "clipboard", value: "Text", summary: job.summary, status: "pending",
                            result: "", createdAt: job.createdAt, approvedUntil: job.approvedUntil,
                            fromAccountId: job.fromAccountId)
            precondition(!state.permitsAutoRun(wrong, enabled: true))
            let stale = try? await other.resolve(job.id, status: "running", approval: 1)
            precondition(stale == nil)
            let claim = try await other.resolve(job.id, status: "running", approval: job.approvedUntil)
            precondition(claim.isClaim(of: job, by: paired.id) && claim.approvedUntil == job.approvedUntil)
            precondition(!state.permitsAutoRun(claim, enabled: true))
            var expired = job
            expired.approvedUntil = 1
            precondition(!state.permitsAutoRun(expired, enabled: true))
            job.fromAccountId = "someone-else"
            precondition(!state.permitsAutoRun(job, enabled: true))
            job.fromAccountId = nil
            precondition(!state.permitsAutoRun(job, enabled: true))
            _ = try await other.resolve(claim.id, status: "done", result: "Fixture receipt")
        }
        try await other.unpair()
    }

    static func checkResources() {
        let start = ContinuousClock.now
        var sampler = ResourceSampler()
        let first = sampler.sample(at: start)
        precondition((first?["cores"] ?? 0) > 0 && (first?["memoryTotalBytes"] ?? 0) > 0)
        precondition(first?["cpuPercent"] == nil && first?["diskTotalBytes"] == nil)
        precondition(sampler.sample(at: start + .seconds(9)) == nil)
        precondition(sampler.sample(at: start + .seconds(10)) != nil)
        precondition(sampler.sample(at: start + .seconds(42))?["cpuPercent"] == nil)
        let baseline: [UInt32] = [10, 5, 5, 3]
        precondition(ResourceSampler.load(from: baseline, to: [11, 6, 7, 3]) == 50)
        precondition(ResourceSampler.load(from: baseline, to: baseline) == nil)
        precondition(ResourceSampler.load(from: baseline, to: [1, 5, 7, 3]) == nil)
        precondition(ResourceSampler.load(from: baseline, to: [10, 5, 7, 3]) == 0)
    }

    static func checkCloud() throws {
        let pin = String(repeating: "a", count: 64), code = String(repeating: "c", count: 43)
        let token = String(repeating: "t", count: 43)
        let url = "https%3A%2F%2Fluma.kaikoh.io"
        let link = "luma://pair?url=" + url + "&pin=" + pin + "&code=" + code
        let cloud = try Invitation(link)
        precondition(cloud.cloud && cloud.base.absoluteString == Invitation.cloudOrigin)
        let reordered = try Invitation("luma://pair?code=" + code + "&pin=" + pin + "&url=" + url)
        precondition(reordered.cloud)
        let saved = Connection(base: cloud.base, pin: pin, token: token, id: "cloud")
        precondition(saved.supportedOrigin && (try? saved.moving(to: "127.0.0.1")) == nil)
        let retired = Connection(base: URL(string: "https://retired.example")!, pin: pin, token: token, id: "old")
        precondition(!retired.supportedOrigin && (try? retired.moving(to: "127.0.0.1")) == nil)
        for suffix in ["%2F", "%3A443", "%3Fx%3D1", ".example", "%23extra", "%2Fapi%2Ftasks"] {
            precondition((try? Invitation(link.replacingOccurrences(of: url, with: url + suffix))) == nil)
        }
        for wrong in [link + "&extra=1", link + "x", String(link.dropLast()),
                      link.replacingOccurrences(of: pin, with: pin.uppercased())] {
            precondition((try? Invitation(wrong)) == nil)
        }
        precondition(CopiedItemPolicy.permits(["public.utf8-plain-text"]))
        for marker in ["org.nspasteboard.ConcealedType", "io.kaikoh.luma.local", "com.apple.passwords"] {
            precondition(!CopiedItemPolicy.permits(["public.utf8-plain-text", marker]))
        }
        precondition(CopiedItemPolicy.fileType(["public.image", "public.png"])?.identifier == "public.png")
        precondition(CopiedItemPolicy.fileType(["com.adobe.pdf"])?.identifier == "com.adobe.pdf")
        precondition(CopiedItemPolicy.fileType(["public.file-url", "public.data"]) == nil)
        precondition(CopiedItemPolicy.fileType(["public.rtf", "public.utf8-plain-text", "public.data"]) == nil)
        precondition(CopiedItemPolicy.permitsName("sample.pdf"))
        precondition(!CopiedItemPolicy.permitsName("client.pem"))
        precondition(CopiedItemPolicy.permitsText("Note Café"))
        for unsafe in [" ", "012345", "Your code is 21 43 67", "https://example.org/?token=t", "file:///item",
                       "https://example.org/#code%3D123", "LUMA://pair", "Bearer example", String(repeating: "a", count: 1801)] {
            precondition(!CopiedItemPolicy.permitsText(unsafe))
        }
        let item = Clip(id: "test", from: "sender", text: "a", createdAt: "", kind: "file", mime: nil, name: "a", size: 2)
        var downloaded = Data()
        for wrong in [ClipChunk(id:"other", offset:0, bytes:"_wE"), ClipChunk(id:"test", offset:1, bytes:"_wE"),
                      ClipChunk(id:"test", offset:0, bytes:"_wE="), ClipChunk(id:"test", offset:0, bytes:"_wEA")] {
            precondition((try? wrong.append(to: &downloaded, for: item)) == nil && downloaded.isEmpty)
        }
        try ClipChunk(id:"test", offset:0, bytes:"_wE").append(to: &downloaded, for: item)
        precondition(downloaded == Data([255, 1]))
        let attachment = try Attachment(name: "sample.bin", data: downloaded)
        precondition(attachment.fingerprint == "437cb43a30226e639b33d84533cfc3ddd970a40055b9c8c0bf7e3795cf184eb6")
        let bytes = CloudTask.encode(Data(repeating: 255, count: ClipChunk.limit))
        let chunk = try CloudTask(path:"clipboard", json:["op":"write", "bytes":bytes], token:token, pin:pin)
        precondition(chunk.body.count < 760_000)
        precondition((try? CloudTask(path:"clipboard", json:["text":bytes], token:token, pin:pin)) == nil)
        for wrong in ["clips", "assist", "accounts", "jobs/a/resolve/extra"] {
            precondition((try? CloudTask(path: wrong, json: [:], token: token, pin: pin)) == nil)
        }
        let jobs = "jobs/a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29/resolve"
        let samples: [(String, [String:Any]?)] = [
            ("pair", ["name":"Fixture", "code":code, "platform":"ios", "capabilities":["note"]]),
            ("state", nil), ("state", ["report":["cores":4, "autoRun":true]]), ("ask", ["text":"Note Café"]), (jobs, ["status":"running"]),
            ("sessions", ["op":"phoneFrame", "jobId":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29", "image":"/9j/2Q=="]),
            ("sessions", ["op":"phoneFrame", "jobId":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29", "stop":true]),
            ("sessions", ["op":"phoneScreen", "id":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29", "action":"frame", "scope":"app", "image":"/9j/2Q=="]),
            ("sessions", ["op":"phoneScreen", "id":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29", "action":"stop"]),
            ("clipboard", ["text":"Note Café"]),
            ("clipboard", ["op":"write", "id":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29", "offset":0, "bytes":"_wE"]),
            ("sessions", ["op":"stop", "chatId":"8f4e0d98-2b9e-4b83-9eb7-b9e1d9c33ab7",
                          "turnId":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29"]),
            ("sessions", ["op":"pause", "chatId":"8f4e0d98-2b9e-4b83-9eb7-b9e1d9c33ab7",
                          "turnId":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29"]),
            ("ask", try checkpointData()),
            ("sessions", ["op":"watch", "after":2, "chatId":"8f4e0d98-2b9e-4b83-9eb7-b9e1d9c33ab7",
                          "turnId":"a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29"])
        ]
        for (path, data) in samples {
            let task = try CloudTask(path: path, json: data, token: path == "pair" ? nil : token, pin: pin)
            FileHandle.standardOutput.write(Data("TEST_CLOUD ".utf8) + task.body + Data("\n".utf8))
            for _ in 0..<3 {
                guard let line = readLine() else { throw LumaError("No cloud fixture") }
                precondition((try? task.open(Data(line.utf8))) == nil)
            }
            guard let line = readLine() else { throw LumaError("No cloud reply") }
            let (status, body) = try task.open(Data(line.utf8))
            precondition(status == (path == "ask" ? 409 : 200))
            if data?["op"] as? String == "watch" {
                let packet = try JSONDecoder().decode(RunPacket.self, from: body)
                precondition(packet.valid(for: packet.session, after: 2) && packet.cursor == 3)
                precondition(packet.session.chatId.uuidString.lowercased() == data?["chatId"] as? String)
                precondition(packet.session.turnId.uuidString.lowercased() == data?["turnId"] as? String)
                continue
            }
            let payload = try JSONDecoder().decode([String:Bool].self, from: body)
            precondition(payload["ok"] == true)
        }
    }

    static func main() async throws {
        // Synthetic authorization states only. Never interact with the host's permissions.
        precondition(PhonePermission.alerts(.notDetermined).shouldPrompt(requested: true))
        precondition(PhonePermission.reminders(.notDetermined).shouldPrompt(requested: true))
        precondition(!PhonePermission.ask.shouldPrompt(requested: false))
        precondition(PhonePermission.alerts(.authorized) == .allowed)
        precondition(PhonePermission.reminders(.fullAccess) == .allowed)
        precondition(PhonePermission.alerts(.denied) == .settings)
        precondition(PhonePermission.alerts(.provisional) == .settings)
        precondition(PhonePermission.reminders(.denied) == .settings)
        precondition(PhonePermission.reminders(.restricted) == .restricted)
        for status in [PhonePermission.allowed, .settings, .restricted] {
            precondition(!status.shouldPrompt(requested: true))
        }
        checkResources()
        try checkNavigation()
        try checkPhoneModel()
        guard let line = readLine() else { throw LumaError("Missing test invite.") }
        try checkCloud()
        // Deterministic offline fixture from hub/pairing-code.js.
        for synthetic in ["0000-1111-2222-3333-4444-5555", "000011112222333344445555",
                          "0000 1111 2222 3333 4444 5555"] {
            let sync = try Invitation(synthetic)
            precondition(sync.cloud && sync.pin == "d45ac10546599ee30d467d98e8f3ecfc21f56db1093a68400277f4862d83ac7c")
            precondition(sync.code == "miTbaEt0AhsuTifZyq51If3kz4kWC1RvlhIqFKY3SoA")
        }
        for bad in ["0000-1111-2222-3333-4444-555", "0000-1111-2222-3333-4444-IUOL",
                    "0000-1111-2222-3333-4444-5555 extra", line + "&extra=true"] {
            precondition((try? Invitation(bad)) == nil)
        }
        let invite = try Invitation(line)
        precondition(LumaURL(URL(string: line)!, paired: false) == nil)
        precondition(invite.base.host == "127.0.0.1")
        for allowed in ["100.64.0.0", "100.91.15.32", "100.127.255.255"] {
            let address = try Invitation(line.replacingOccurrences(of: "127.0.0.1", with: allowed))
            precondition(address.base.host == allowed && address.pin == invite.pin)
        }
        for bad in [
            line.replacingOccurrences(of: "127.0.0.1", with: "100.63.255.255"),
            line.replacingOccurrences(of: "127.0.0.1", with: "100.128.0.0"),
            line.replacingOccurrences(of: "https", with: "http"),
            line.replacingOccurrences(of: "127.0.0.1", with: "example.com"),
            line + "&code=second",
            line.replacingOccurrences(of: invite.pin, with: "123")
        ] {
            precondition((try? Invitation(bad)) == nil)
        }
        for (action, argument) in [("timer", "0"), ("timer", "86401"), ("open_url", "file:///"),
                                   ("open_url", "https://user@example.org"), ("script", "foo")] {
            precondition((try? Command(action: action, value: argument)) == nil)
        }
        // A failed pin match must leave the one-use code redeemable.
        let invalid = try Invitation(line.replacingOccurrences(of: invite.pin, with: String(repeating: "1", count: 64)))
        do {
            _ = try await Hub.pair(invalid, name: "Bad pin")
            throw LumaError("Unexpected pairing with a different certificate.")
        } catch is URLError {}

        let saved = try await Hub.pair(invite, name: "Ephemeral iPhone")
        precondition(saved.supportedOrigin && !saved.cloud)
        let hub = Hub(saved)
        let snapshot = try await hub.state()
        precondition(snapshot.me == saved.id && snapshot.devices.count == 2)
        try await hub.reportResources(["cores": 4, "cpuPercent": 33.5, "memoryTotalBytes": 8_000_000_000,
                                       "memoryAvailableBytes": 3_000_000_000])
        precondition(snapshot.clipSync == false && snapshot.clips?.isEmpty == true)
        try await hub.clipboard(.enabled(true))
        try await hub.clipboard(.share("Shared tea"))
        let shared = try await hub.state()
        guard shared.clipSync == true, let clip = shared.clips?.first,
              clip.text == "Shared tea", clip.from == saved.id else {
            throw LumaError("Missing shared clipboard entry.")
        }
        try await checkAccounts(owner: hub)
        try await hub.clipboard(.enabled(false))
        let hidden = try await hub.state()
        precondition(hidden.clipSync == false && hidden.clips?.isEmpty == true)
        try await hub.clipboard(.enabled(true))
        try await hub.clipboard(.delete(clip.id))
        let empty = try await hub.state()
        precondition(empty.clips?.isEmpty == true)
        let chat = UUID()
        let request = try await hub.ask("note Green tea", target: saved.id, chatID: chat)
        guard let job = request.job, job.action == "note", job.value == "Green tea" else {
            throw LumaError("Incorrect note proposal.")
        }
        let signed = try await hub.state()
        precondition(job.accountRun == true && signed.permitsAutoRun(job, enabled: false))
        var wrongAccount = job
        wrongAccount.fromAccountId = "other-account"
        precondition(!signed.permitsAutoRun(wrongAccount, enabled: false))
        var stale = job
        stale.approvedUntil = Int64.max
        precondition(!signed.permitsAutoRun(stale, enabled: true))
        let claim = try await hub.resolve(job.id, status: "running")
        precondition(claim.isClaim(of: job, by: saved.id))
        let changed = Job(id: job.id, from: job.from, fromAccountName: job.fromAccountName,
                          fromDeviceName: job.fromDeviceName, target: job.target, text: job.text,
                          action: "note", value: "Coffee", summary: job.summary,
                          status: "running", result: "", createdAt: job.createdAt)
        precondition(!changed.isClaim(of: job, by: saved.id))
        let done = try await hub.resolve(job.id, status: "done", result: "Test receipt")
        precondition(done.status == "done" && done.result == "Test receipt")
        guard let pending = try await hub.ask("Set a 5 minute timer", target: "mac", chatID: chat).job else {
            throw LumaError("No timer proposal.")
        }
        precondition(pending.status == "done" && pending.action == "timer")
        let nextChat = UUID()
        _ = try await hub.ask("What can you do?", target: saved.id, chatID: nextChat)
        guard let metrics = try await hub.state().metrics else { throw LumaError("Missing usage report.") }
        precondition(metrics.current(chat)?.requests == 2)
        precondition(metrics.current(nextChat)?.requests == 1)
        precondition(metrics.total.requests == 3 && metrics.total.cost == 0)
        let legacy = try JSONDecoder().decode(Snapshot.self, from: Data(#"{"self":"pc","devices":[],"jobs":[]}"#.utf8))
        precondition(legacy.metrics == nil && legacy.intelligence == nil && legacy.chatSessions == nil && legacy.agent == nil)
        let agentState = try JSONDecoder().decode(Snapshot.self, from: Data(#"{"self":"pc","devices":[],"jobs":[],"agent":{"enabled":true,"name":"Claude · fixture","external":true}}"#.utf8))
        precondition(agentState.agent?.enabled == true && agentState.agent?.provider == "Claude")
        precondition(AgentService.requested("  AGENT: calculate 5 + 2") && !AgentService.requested("Tell me about an agent:"))
        precondition(AgentService(enabled: true, external: true, name: "https://private.invalid").provider == "External AI")
        let priced = try JSONDecoder().decode(Snapshot.self, from: Data(#"{"self":"pc","devices":[],"jobs":[],"intelligence":{"provider":"openai","name":"private","enabled":true,"local":false,"model":"gpt-5.2"},"metrics":{"total":{"requests":2,"calls":2,"input":5,"output":10,"measured":1,"missingUsage":1,"external":2,"cost":0.01,"unpriced":1},"sessions":[{"id":"a","category":"Chat","updatedAt":"","requests":1,"calls":1,"input":0,"output":0,"missingUsage":1,"cost":0,"external":1,"unpriced":1}]}}"#.utf8))
        precondition(priced.intelligence?.label == "External AI · OpenAI · gpt-5.2")
        let custom = AIService(provider: "ollama-custom", model: "https://private.invalid", enabled: true, local: false)
        precondition(custom.external && !custom.label.contains("private"))
        precondition(priced.metrics?.total.costLabel.hasPrefix("Est. ") == true && priced.metrics?.total.costLabel.hasSuffix(" + unknown") == true)
        precondition(priced.metrics?.total.tokenLabel == "15 tokens · partial")
        precondition(priced.metrics?.sessions.first?.totals.costLabel == "Unknown")
        precondition(priced.metrics?.sessions.first?.totals.tokenLabel == "Tokens unavailable")
        try checkChatMode()
        try checkRunUsage()
        try checkProgressPackets()
        try await checkSessions(hub: hub, saved: saved)
        try await checkProgress(hub: hub, saved: saved)
        try await checkPause(hub: hub, saved: saved)
        try await checkGoals(hub: hub, me: saved.id)
        try await checkSchedule(hub: hub, me: saved.id)
        try await checkPlacement(hub, me: saved.id)
        try await checkPhoneQuestion(hub, me: saved.id)
        try await checkRemoteApproval(hub, me: saved.id)
        try await hub.unpair()
        print("PASS · Live Agent replay, cancellation and stale updates, background turn recovery, deduplication, Pause, Stop, Steer and verified Continue, Luma sync encryption and correlation, opt-in remote approval, placement choices, CPU delta, resource cadence and pinned upload, chat usage, account totals, navigation, widget links, Tailscale address parsing, TLS pinning, account-scoped sharing and revocation, text, PNG and binary attachment transport, goals, recurring schedules, approvals, receipts, cancellation and unpair")
    }
}
