import AppKit

/// Catalogs are fresh per invocation. Launch paths always originate here.
@MainActor
struct ApplicationCatalog {
    struct Entry {
        let name: String
        let location: URL
        let browser: Bool
    }

    static let current = ApplicationCatalog()
    let entries: [Entry]

    var labels: [String: [String]] {
        ["apps": entries.map(\.name), "browsers": entries.filter(\.browser).map(\.name)]
    }

    func lookup(_ name: String, browser: Bool = false) throws -> Entry {
        guard Self.validName(name),
              let entry = entries.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }),
              !browser || entry.browser else {
            throw Failure(browser ? "Choose an installed app that handles HTTPS links."
                                  : "Choose an app installed in Applications on this Mac.")
        }
        return entry
    }

    private static func validName(_ name: String) -> Bool {
        let forbidden = CharacterSet.controlCharacters.union(.newlines)
            .union(CharacterSet(charactersIn: "/\\:;|\u{60}<>$"))
        return !name.isEmpty && name.count <= 180 && !name.hasPrefix("-") &&
            !name.lowercased().hasSuffix(".app") && name.rangeOfCharacter(from: forbidden) == nil
    }

    private init() {
        let workspace = NSWorkspace.shared
        let files = FileManager.default
        let handlers = workspace.urlsForApplications(toOpen: URL(string: "https://example.org/")!)
        let handlerPaths = Set(handlers.map { $0.resolvingSymlinksInPath().path })
        let folders = [URL(fileURLWithPath: "/System/Applications", isDirectory: true),
                       URL(fileURLWithPath: "/Applications", isDirectory: true),
                       files.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)]
        var found: [String: Entry] = [:]

        func include(_ app: URL) {
            guard app.isFileURL, app.pathExtension.lowercased() == "app",
                  let bundle = Bundle(url: app), bundle.bundleIdentifier != nil,
                  let executable = bundle.executableURL, files.isExecutableFile(atPath: executable.path),
                  (bundle.object(forInfoDictionaryKey: "LSBackgroundOnly") as? Bool) != true else { return }
            var name = files.displayName(atPath: app.path).trimmingCharacters(in: .whitespacesAndNewlines)
            if name.lowercased().hasSuffix(".app") { name.removeLast(4) }
            guard Self.validName(name), found[name.lowercased()] == nil else { return }
            let browser = handlerPaths.contains(app.resolvingSymlinksInPath().path)
            found[name.lowercased()] = Entry(name: name, location: app, browser: browser)
        }

        func scan(_ folder: URL, depth: Int) {
            let keys: Set<URLResourceKey> = [.isDirectoryKey,.isPackageKey,.isSymbolicLinkKey]
            guard let children = try? files.contentsOfDirectory(at: folder,
                includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles]) else { return }
            for child in children.sorted(by: { $0.path < $1.path }) {
                if child.pathExtension.lowercased() == "app" {
                    include(child)
                } else if depth > 0, let info = try? child.resourceValues(forKeys: keys),
                          info.isDirectory == true, info.isPackage != true, info.isSymbolicLink != true {
                    // Include Utilities and vendor folders. Never descend into an app bundle.
                    scan(child, depth: depth - 1)
                }
            }
        }

        // Finder is installed under CoreServices, outside the Applications roots.
        if let finder = workspace.urlForApplication(withBundleIdentifier: "com.apple.finder") { include(finder) }
        for folder in folders { scan(folder, depth: 2) }
        // System browsers may be exposed only through hidden Cryptex symlinks.
        // Resolve the registered HTTPS handlers from Launch Services as well.
        for handler in handlers where handler.path.contains("/Applications/") {
            include(handler)
        }
        entries = found.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}
