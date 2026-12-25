import AppKit
import ApplicationServices
import AudioToolbox
import CoreAudio
import Darwin

@MainActor
extension Action {
    func run() async throws -> String {
        switch self {
        case .launch(let name, let app):
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = true
            _ = try await NSWorkspace.shared.openApplication(at: app, configuration: configuration)
            return "Opened \(name)."
        case .browse(let name, let app, let url):
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = true
            _ = try await NSWorkspace.shared.open([url], withApplicationAt: app, configuration: configuration)
            return "Sent the link to \(name)."
        case .volume(let level):
            try setVolume(level)
            return "Set output volume to \(level)%."
        case .window(let placement):
            return try WindowControl.move(placement)
        case .open(let url):
            guard NSWorkspace.shared.open(url) else { throw Failure("No app could open this link.") }
            return "Sent the link to macOS."
        case .maps(let url):
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Maps")
                else { throw Failure("Couldn’t find Apple Maps on this Mac.") }
            _ = try await NSWorkspace.shared.open([url], withApplicationAt: app,
                                                  configuration: NSWorkspace.OpenConfiguration())
            return "Sent the search to Maps."
        case .clipboard(let text):
            let board = NSPasteboard.general
            board.clearContents()
            guard board.setString(text, forType: .string) else {
                throw Failure("Couldn’t write to the Mac clipboard.")
            }
            return "Copied to the Mac clipboard."
        case .shortcut(let name):
            try runShortcut(name)
            return "Finished the “\(name)” Shortcut."
        }
    }

    private func setVolume(_ level: Int) throws {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice,
                                                mScope: kAudioObjectPropertyScopeGlobal,
                                                mElement: kAudioObjectPropertyElementMain)
        var device = AudioDeviceID(kAudioObjectUnknown)
        var length = UInt32(MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil,
                                         &length, &device) == noErr, device != kAudioObjectUnknown else {
            throw Failure("No audio output is available.")
        }
        address.mSelector = kAudioHardwareServiceDeviceProperty_VirtualMainVolume
        address.mScope = kAudioDevicePropertyScopeOutput
        var scalar = Float32(level) / 100
        var writable = DarwinBoolean(false)
        guard AudioObjectIsPropertySettable(device, &address, &writable) == noErr,
              writable.boolValue,
              AudioObjectSetPropertyData(device, &address, 0, nil,
                                         UInt32(MemoryLayout<Float32>.size), &scalar) == noErr else {
            throw Failure("This output does not support software volume control. Check the selected audio device.")
        }
    }

    private func runShortcut(_ name: String) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/shortcuts")
        process.arguments = ["run", name]
        // Only pass this exact name as an argument. Never pipe through a shell or
        // forward any private output, environment tokens or prompt text to the hub.
        process.environment = ["PATH": "/usr/bin:/bin", "HOME": NSHomeDirectory()]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let finished = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in finished.signal() }
        try process.run()
        if finished.wait(timeout: .now() + 30) == .timedOut {
            if process.isRunning { process.terminate() }
            throw Failure("Shortcut timed out. Check Shortcuts before trying again, as it may still be running.")
        }
        guard process.terminationReason == .exit, process.terminationStatus == 0 else {
            throw Failure("The Shortcut failed. Check the name and required permissions in Shortcuts.")
        }
    }
}

@main
struct LumaAction {
    struct Response: Encodable {
        let ok: Bool
        let result: String
    }

    private static func readRequest() throws -> Data {
        var input = Data()
        while let chunk = try FileHandle.standardInput.read(upToCount: 4096), !chunk.isEmpty {
            input.append(chunk)
            guard input.count <= 32768 else { throw Failure("Request exceeds 32 KiB.") }
        }
        return input
    }

    // A private, demand-only pipe. Never feed this input to the action decoder.
    @MainActor private static func readFrames() async throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        var source: AssistCommand.FrameSource?
        defer { alarm(0) }
        for sequence in 1...Int.max {
            alarm(20)
            var bytes = [UInt8](repeating: 0, count: 64)
            let count = bytes.withUnsafeMutableBytes { Darwin.read(STDIN_FILENO, $0.baseAddress, $0.count) }
            // "frame 3", or with what is looked at: "frame 3 display window", 0 for none.
            guard count > 0, bytes[count - 1] == 10 else { return }
            let words = String(decoding: bytes.prefix(count - 1), as: UTF8.self).split(separator: " ")
            guard words.count == 2 || words.count == 4, words[0] == "frame", words[1] == "\(sequence)" else { return }
            let view = ScreenView.named(Array(words.dropFirst(2)))
            alarm(8)
            var reply: AssistCommand.Reply
            do {
                let place = try Screens.place(view)
                let pointer = view.pointer != false
                if source?.id != place.display || source?.area != place.area || source?.pointer != pointer {
                    source = AssistCommand.FrameSource(id: place.display, area: place.area, pointer: pointer)
                }
                reply = try await source!.capture()
            } catch is WindowGone {
                reply = .init(ok: false, code: "window_gone")
            } catch let error as ShareDisplay {
                reply = .init(ok: false, screenReason: error.reason)
            } catch {
                return
            }
            reply.frameSequence = sequence
            try autoreleasepool {
                var line = try encoder.encode(reply)
                guard line.count <= 530_000 else { throw ShareDisplay.capture }
                line.append(10)
                try FileHandle.standardOutput.write(contentsOf: line)
            }
            if !reply.ok && reply.code != "window_gone" { return }
        }
    }

    // The one helper that makes the inputs of a session, in order: one command on each line, one answer for each.
    // Each command lets go of what it pressed before it ends, save the button of a live drag (HeldButton). When the
    // pipe closes, the helper ends.
    @MainActor private static func readInputs() async throws {
        // However the helper ends, a held button is let go first. A closed pipe to the hub is an error to write to.
        signal(SIGPIPE, SIG_IGN)
        let ends = [SIGTERM, SIGINT, SIGHUP, SIGALRM].map { number in
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
            source.setEventHandler {
                // The helper ends, also where the release itself does not.
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { _exit(1) }
                HeldButton.shared.letGo()
                _exit(1)
            }
            source.resume()
            return source
        }
        defer {
            HeldButton.shared.letGo()
            ends.forEach { $0.cancel() }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        while let line = readLine(strippingNewline: true) {
            guard line.utf8.count <= 32768 else { return }
            alarm(8)
            let reply = await answer(Data(line.utf8), only: true)
            var out = try encoder.encode(reply)
            out.append(10)
            try FileHandle.standardOutput.write(contentsOf: out)
            alarm(0)
        }
    }

    @MainActor private static func answer(_ data: Data, only inputs: Bool = false, check: Bool = false) async
        -> AssistCommand.Reply {
        do {
            let request = try AssistCommand(data)
            if inputs {
                switch request {
                case .pointer, .drag, .release, .scroll, .type, .key: break
                default: return .init(ok: false, error: "Only an input is taken here.")
                }
            }
            // A button may be held only by the helper that stays, and so can let it go.
            if !inputs, !check, case .drag = request { return .init(ok: false, error: "Only an input is taken here.") }
            if check { return .init(ok: true) }
            struct Looked: Decodable {
                let view: ScreenView?
                let own: Bool?
                let relayed: Bool?
            }
            let looked = try? JSONDecoder().decode(Looked.self, from: data)
            return try await request.run(view: looked?.view ?? ScreenView(), own: looked?.own == true,
                                         relayed: looked?.relayed == true,
                                         ended: { inputs && AssistCommand.hungUp(STDIN_FILENO) })
        } catch is WindowGone {
            return .init(ok: false, error: "That window closed.", code: "window_gone")
        } catch let display as ShareDisplay {
            return .init(ok: false, error: display.message, screenReason: display.reason)
        } catch let field as AssistCommand.PasswordField {
            return .init(ok: false, error: field.errorDescription, code: "password_field")
        } catch {
            return .init(ok: false, error: (error as? Failure)?.detail ?? "Could not read the assistance request.")
        }
    }

    @MainActor static func main() async {
        let response: Response
        do {
            let arguments = Array(CommandLine.arguments.dropFirst())
            if arguments == ["--unlock"] || arguments == ["--grant"] {
                UnlockHelper.serve(grant: arguments == ["--grant"])
                return
            }
            if arguments == ["--frames"] {
                try? await readFrames()
                return
            }
            if arguments == ["--permissions"] {
                // Probe in the actual action process. Never request access,
                // enumerate windows, capture a frame or send a test event.
                let permissions = [
                    "screenRecording": CGPreflightScreenCaptureAccess(),
                    "accessibility": AXIsProcessTrusted(),
                    "postEvent": CGPreflightPostEventAccess()
                ]
                FileHandle.standardOutput.write(try JSONEncoder().encode(permissions) + Data([10]))
                return
            }
            if arguments == ["--catalog"] {
                let data = try JSONEncoder().encode(ApplicationCatalog.current.labels)
                FileHandle.standardOutput.write(data + Data([10]))
                return
            }
            if arguments.first == "--stream", arguments.count == 1 || arguments.count == 3 {
                let view = ScreenView.named(arguments.dropFirst().map { Substring($0) })
                do { try await LiveStream.run(view) } catch is WindowGone { exit(6) } catch { exit(4) }
                return
            }
            if arguments == ["--inputs"] {
                try? await readInputs()
                return
            }
            if arguments == ["--assist"] || arguments == ["--assist", "--check"] {
                let reply: AssistCommand.Reply
                do {
                    reply = await answer(try readRequest(), check: arguments.last == "--check")
                } catch {
                    reply = .init(ok: false, error: "Could not read the assistance request.")
                }
                let encoder = JSONEncoder()
                encoder.outputFormatting = .withoutEscapingSlashes
                FileHandle.standardOutput.write(try encoder.encode(reply) + Data([10]))
                return
            }
            guard arguments.isEmpty || arguments == ["--check"] else {
                throw Failure("Usage: luma-action [--check | --catalog | --permissions | --assist [--check]]")
            }
            let input = try readRequest()
            guard let request = try? JSONDecoder().decode(Request.self, from: input)
                else { throw Failure("Expected a JSON action and string value.") }
            let action = try Action(request)
            if arguments == ["--check"] {
                response = Response(ok: true, result: "Valid action. No changes made.")
            } else {
                response = Response(ok: true, result: try await action.run())
            }
        } catch {
            response = Response(ok: false, result: error.localizedDescription)
        }
        if let data = try? JSONEncoder().encode(response) {
            FileHandle.standardOutput.write(data + Data([10]))
        }
    }
}
