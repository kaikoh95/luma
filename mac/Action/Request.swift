import Foundation

struct Failure: Error, LocalizedError {
    let detail: String
    init(_ detail: String) { self.detail = detail }
    var errorDescription: String? { detail }
}

struct Request: Decodable {
    let action: String
    let value: String
}

enum Placement: String { case left, right, maximize, center }

enum Action {
    case launch(name: String, app: URL)
    case browse(name: String, app: URL, url: URL)
    case volume(Int)
    case window(Placement)
    case open(URL)
    case maps(URL)
    case clipboard(String)
    case shortcut(String)

    private struct Browse: Decodable {
        let browser: String
        let url: String
    }

    private static func https(_ value: String) throws -> URL {
        guard value.lowercased().hasPrefix("https://"),
              value.rangeOfCharacter(from: .controlCharacters.union(.whitespacesAndNewlines)) == nil,
              !value.contains("\\"), let components = URLComponents(string: value),
              components.scheme?.lowercased() == "https",
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              let url = components.url else {
            throw Failure("Use a full HTTPS link without embedded credentials.")
        }
        return url
    }

    @MainActor init(_ raw: Request) throws {
        let value = raw.value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, !raw.value.utf8.contains(0) else {
            throw Failure("A value is required.")
        }
        let singleLine = raw.value.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
        switch raw.action {
        case "launch":
            guard singleLine else { throw Failure("Use a single app name.") }
            let app = try ApplicationCatalog.current.lookup(value)
            self = .launch(name: app.name, app: app.location)
        case "browse":
            guard let handoff = try? JSONDecoder().decode(Browse.self, from: Data(value.utf8)) else {
                throw Failure("Specify a browser and an HTTPS link.")
            }
            let url = try Self.https(handoff.url)
            let app = try ApplicationCatalog.current.lookup(handoff.browser, browser: true)
            self = .browse(name: app.name, app: app.location, url: url)
        case "volume":
            guard value.utf8.allSatisfy({ (48...57).contains($0) }),
                  let level = Int(value), (0...100).contains(level) else {
                throw Failure("Use a whole number from 0 to 100.")
            }
            self = .volume(level)
        case "window":
            guard let position = Placement(rawValue: value) else {
                throw Failure("Choose left, right, maximize or center.")
            }
            self = .window(position)
        case "open_url":
            self = .open(try Self.https(raw.value))
        case "maps":
            var link = URLComponents()
            link.scheme = "https"
            link.host = "maps.apple.com"
            link.path = "/"
            link.queryItems = [URLQueryItem(name: "q", value: value)]
            guard let url = link.url else { throw Failure("Check the Maps search text.") }
            self = .maps(url)
        case "clipboard": self = .clipboard(raw.value)
        case "shortcut":
            guard singleLine, value.count <= 100, !value.hasPrefix("-") else {
                throw Failure("Use a single Shortcut name up to 100 characters, without a leading dash.")
            }
            self = .shortcut(value)
        default: throw Failure("Unsupported Mac action.")
        }
    }
}
