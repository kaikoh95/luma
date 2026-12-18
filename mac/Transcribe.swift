import Foundation

// Only the coordinator resolves an attachment ID to a private local file.
// Return speech to the requesting editor without writing a transcript to disk.
@main
struct Transcribe {
    struct Request: Decodable {
        let path: String
        let language: String
    }

    static func main() async {
        var result = [String: String]()
        #if compiler(>=6.2)
        if #available(macOS 26, *) {
            do {
                let data = FileHandle.standardInput.readDataToEndOfFile()
                let request = try JSONDecoder().decode(Request.self, from: data)
                let (file, languages) = try await LocalSpeech.prepare(URL(fileURLWithPath: request.path))
                let locale = Locale(identifier: request.language)
                if let match = languages.first(where: { $0.language == locale.language })
                    ?? languages.first(where: { $0.language.languageCode == locale.language.languageCode }) {
                    result["text"] = try await LocalSpeech.transcribe(file, match)
                }
            } catch { /* The editor offers manual entry when recognition fails. */ }
        }
        #endif
        if let data = try? JSONEncoder().encode(result) {
            FileHandle.standardOutput.write(data)
        }
    }
}
