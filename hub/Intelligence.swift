import Foundation
import FoundationModels

@available(macOS 26.0, *)
@Generable
enum Action: String, Codable {
    case chat, timer, note, maps, reminder, launch, window, volume, clipboard, routine, browse, open_url
}

@available(macOS 26.0, *)
@Generable
struct Proposal: Encodable {
    @Guide(description: "Use chat for questions, writing, discussion, ambiguous and unsupported actions.")
    var action: Action
    @Guide(description: "Empty for chat. Otherwise exact action argument, seconds for timers, integer percent for volume.")
    var value: String
    @Guide(description: "For chat only, a concise plain text response. For an action return an empty string.")
    var reply: String
}

@available(macOS 26.0, *)
@Generable
struct Outline: Encodable {
    @Guide(description: "Up to six individual commands in execution order. Empty if unsupported.")
    var commands: [String]
}

@available(macOS 26.0, *)
@Generable
struct Navigation: Encodable {
    @Guide(description: "Name of the requested browser, or empty if unspecified.")
    var browser: String
    @Guide(description: "A complete HTTPS URL for the requested public website or page. Empty if uncertain.")
    var url: String
    @Guide(description: "One clarification question if uncertain. Otherwise empty.")
    var question: String
}

struct Query: Decodable {
    let text: String
    let capabilities: [String]
    let context: String
    let apps: [String]?
    let browsers: [String]?
}

@main struct LumaIntelligence {
    static func main() async {
        guard #available(macOS 26.0, *), case .available = SystemLanguageModel.default.availability else {
            print(#"{"available":false}"#)
            return
        }
        if CommandLine.arguments.contains("--check") {
            print(#"{"available":true}"#)
            return
        }
        do {
            let input = try JSONDecoder().decode(Query.self, from: FileHandle.standardInput.readDataToEndOfFile())
            if CommandLine.arguments.contains("--chat") {
                let companion = LanguageModelSession(instructions: """
                    You are Luma, a thoughtful personal assistant. Answer the question directly in the user's language.
                    Use earlier conversation only as context. Be specific, clear and brief.
                    This is a conversation turn. You have no live access to apps, terminal contents, files, websites or accounts.
                    Never claim an action was taken or invent a result, task status or live information.
                    If asked to do something beyond your abilities, ask one short clarifying question or explain the limitation.
                    """)
                let response = try await companion.respond(to: "Earlier conversation:\n\(input.context)\nLatest message:\n\(input.text)")
                FileHandle.standardOutput.write(try JSONEncoder().encode(["action":"chat","reply":response.content]))
                return
            }
            if CommandLine.arguments.contains("--navigate") {
                let navigator = LanguageModelSession(instructions: """
                    Convert a person's request to visit a website into a navigation proposal for them to approve.
                    If given a well-known service by name use its official public HTTPS home page.
                    Preserve an explicit URL exactly. Do not invent private addresses, account data or actions.
                    Opening a browser and visiting a website is a single navigation.
                    For an ambiguous site, missing destination, or request requiring other actions ask a clarification instead.
                    """)
                let route = try await navigator.respond(to: input.text, generating: Navigation.self)
                FileHandle.standardOutput.write(try JSONEncoder().encode(route.content))
                return
            }
            if CommandLine.arguments.contains("--outline") {
                let planner = LanguageModelSession(instructions: """
                    Propose a short device routine for the person to edit and approve. Never claim to execute anything.
                    Return an array containing one simple command per element, without numbers or extra commentary.
                    Use only command formats from this list. Substitute real values for items in brackets.
                    \(input.context)
                    Never invent personal data. Omit a step you cannot express in those formats.
                    """)
                let plan = try await planner.respond(to: input.text, generating: Outline.self)
                FileHandle.standardOutput.write(try JSONEncoder().encode(plan.content))
                return
            }
            if CommandLine.arguments.contains("--write") {
                let writer = LanguageModelSession(instructions: """
                    You are Luma, a careful editor. Work on the requested written deliverable.
                    Return only the requested text, up to 230 words. Do not add a preamble.
                    You cannot browse, send messages, access accounts, or take external actions.
                    Avoid invented facts. Label assumptions or facts that require verification.
                    """)
                let output = try await writer.respond(to: input.text)
                FileHandle.standardOutput.write(try JSONEncoder().encode(["reply":output.content]))
                return
            }
            let session = LanguageModelSession(instructions: """
                You are Luma, a concise personal companion. Help with writing, planning and everyday questions.
                You cannot read the user's screen, files or accounts, browse, or perform actions.
                Never claim to have taken an action. Propose only actions explicitly requested in the latest message.
                Use routine for a request with multiple independent actions. Put simple commands separated by newlines in value.
                Example command formats: Open [app], Set volume to [percent]%, Note [text], Set a timer for [minutes] minutes.
                For navigation choose browse for a named browser, open_url otherwise. Put the full HTTPS address in value.
                A browser launch with a website is a single navigation. For a known website name use its official public address.
                Valid actions for this device: \(input.capabilities.joined(separator: ", ")).
                window expects left, right, center or maximize. launch expects an installed application name.
                Names of installed apps, for matching only: \((input.apps ?? []).joined(separator: ", ")).
                Browsers, for matching only: \((input.browsers ?? []).joined(separator: ", ")).
                reminder is an undated task title. maps is a place search. note saves text. clipboard writes text.
                When unsure, choose chat and clarify. Never invent arguments.
                """)
            let prompt = "Earlier conversation for context only:\n\(input.context)\nLatest message:\n\(input.text)"
            let result = try await session.respond(to: prompt, generating: Proposal.self)
            FileHandle.standardOutput.write(try JSONEncoder().encode(result.content))
        } catch {
            print(#"{"error":"Could not answer on this Mac."}"#)
        }
    }
}
