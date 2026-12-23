import AppKit
import Foundation

// The real classes Hub and PressPrompt over a made-up bundle (Contract 3F). The two answers of the person are the
// only made-up ones: the sheet says approve, and the argument says what macOS says. It calls no LAContext.
// Usage, with LUMA_HOME set to the folder of the run: press-host <port> yes|no
@main
@MainActor
struct PressHost {
    static func main() async {
        _ = NSApplication.shared
        do {
            try await run()
            exit(EXIT_SUCCESS)
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(EXIT_FAILURE)
        }
    }

    static func run() async throws {
        let arguments = CommandLine.arguments
        guard arguments.count == 3, let port = UInt16(arguments[1]), ["yes", "no"].contains(arguments[2]),
              let home = ProcessInfo.processInfo.environment["LUMA_HOME"], home.hasPrefix("/") else {
            throw StartupError("usage: press-host <port> yes|no, with LUMA_HOME")
        }
        let folder = URL(fileURLWithPath: home)
        guard let bundle = Bundle(url: folder.appendingPathComponent("mac/bin/Luma.app")) else {
            throw StartupError("No bundle.")
        }
        LocalServer.origin = URL(string: "http://127.0.0.1:\(port)/")!

        let hub = Hub()
        defer { hub.stop() }
        try await hub.start(bundle: bundle)
        let press = PressPrompt(hub: hub, window: { nil })
        press.ask = { _ in .approve }
        press.authenticate = { _ in arguments[2] == "yes" }
        // The screen of an unattended Mac may go to sleep during a run.
        press.interruptions = []

        let asked = folder.appendingPathComponent("asked.jsonl")
        let presses = folder.appendingPathComponent("presses.jsonl")
        var opened = 0, written = Data()
        while true {
            // Looked for before the list is read, so that every handoff named before the result is opened.
            let done = FileManager.default.fileExists(atPath: folder.appendingPathComponent("result.json").path)
            // A line that is still being written has no line feed yet, and is left for the next round.
            let text = (try? String(contentsOf: asked, encoding: .utf8)) ?? ""
            let handoffs = text.components(separatedBy: "\n").dropLast()
            for line in handoffs.dropFirst(opened) {
                let handoff = try JSONDecoder().decode(String.self, from: Data(line.utf8))
                let outcome = await press.open(handoff)
                let entry = try JSONSerialization.data(withJSONObject: ["handoff": handoff, "outcome": "\(outcome)"])
                written.append(entry)
                written.append(0x0A)
                try written.write(to: presses, options: .atomic)
                opened += 1
            }
            if done { return }
            guard hub.ready else { throw StartupError("The hub ended.") }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
    }
}
