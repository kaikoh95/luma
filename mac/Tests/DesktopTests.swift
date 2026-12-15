import Foundation

@main
struct DesktopTests {
    static func main() {
        guard let metadata = Bundle(path: "bin/Luma.app")?.infoDictionary else {
            fatalError("Missing the built Luma app.")
        }
        precondition(metadata["LSUIElement"] as? Bool != true)
        precondition(metadata["LSBackgroundOnly"] as? Bool != true)
        precondition(metadata["LSMultipleInstancesProhibited"] as? Bool == true)

        let time = Date(timeIntervalSince1970: 100)
        let first = Desktop.ProcessOrder(date: time, pid: 700)
        let later = Desktop.ProcessOrder(date: time.addingTimeInterval(1), pid: 60)
        let tie = Desktop.ProcessOrder(date: time, pid: 701)
        precondition(first < later && first < tie && !(first < first))
        precondition(Desktop.ProcessOrder(date: nil, pid: 5) < Desktop.ProcessOrder(date: nil, pid: 6))

        let base = NSRect(x: 0, y: 40, width: 1280, height: 740)
        let second = NSRect(x: -1600, y: 40, width: 1600, height: 1040)
        let frame = NSRect(x: -1430, y: 40, width: 1160, height: 800)
        precondition(Desktop.recoveryFrame(frame, visible: [base, second]) == nil)
        precondition(Desktop.recoveryFrame(frame, visible: []) == nil)
        let restored = Desktop.recoveryFrame(frame, visible: [base])!
        precondition(base.contains(restored) && restored.midX == base.midX)
        precondition(Desktop.recoveryFrame(restored, visible: [base]) == nil)
        precondition(Desktop.recoveryFrame(base.offsetBy(dx: 0, dy: 80), visible: [base]) == base)
        print("Passed regular app metadata, primary instance selection and disconnected display recovery.")
    }
}
