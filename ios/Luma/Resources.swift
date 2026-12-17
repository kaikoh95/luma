import Darwin
import Foundation
#if canImport(FoundationModels) && os(iOS)
import FoundationModels
#endif

enum PhoneModel: Equatable {
    case ready, disabled, preparing, updateRequired, unavailable

    static var current: Self {
        #if canImport(FoundationModels) && os(iOS)
        if #available(iOS 26, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return .ready
            case .unavailable(.appleIntelligenceNotEnabled): return .disabled
            case .unavailable(.modelNotReady): return .preparing
            case .unavailable: break
            }
        } else { return .updateRequired }
        #endif
        return .unavailable
    }

    // Keep local settings and the reason for unavailability on this iPhone.
    var report: [String: Bool] { ["apple": self == .ready] }
    static func bounded(_ text: String) -> String {
        var units = 0
        return String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix { character in
            units += character.utf16.count
            return units <= 4000
        })
    }
    var label: String {
        switch self {
        case .ready: "Apple Intelligence is ready"
        case .disabled: "Apple Intelligence is off"
        case .preparing: "Apple Intelligence is getting ready"
        case .updateRequired: "On-device AI needs iOS 26 or later"
        case .unavailable: "On-device AI unavailable"
        }
    }

    var guide: String {
        switch self {
        case .ready: "Questions asked here stay on this iPhone. Questions sent by your workspace return answers to your coordinator."
        case .disabled: "To use it here, turn on Apple Intelligence in iPhone Settings. Your coordinator remains available."
        case .preparing: "Keep your iPhone on Wi-Fi and power while iOS prepares the model. You can use your coordinator meanwhile."
        case .updateRequired: "Check Settings → General → Software Update and Apple’s device requirements. You can use your coordinator on this version."
        case .unavailable: "Check Apple’s supported devices, languages and regions. Choose a provider on your coordinator to keep working."
        }
    }

    #if os(iOS)
    static func answer(_ question: String) async throws -> String {
        guard current == .ready, !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              question.utf16.count <= 2000 else { throw LumaError("Check the question and try again.") }
        #if canImport(FoundationModels)
        if #available(iOS 26, *) {
            // A single, fresh, tool-free session. Never forward a private
            // question to the coordinator if the local model fails.
            let session = LanguageModelSession(instructions:
                "Answer the question using only the supplied text. You cannot run actions or access devices.")
            return try await session.respond(to: question).content
        }
        #endif
        throw LumaError("Apple Intelligence isn’t available on this iPhone.")
    }
    #endif
}

#if os(iOS)
import SwiftUI

struct PhoneModelView: View {
    var whenReadyOnly = false
    @Environment(\.scenePhase) private var phase
    @State private var status = PhoneModel.current
    @State private var showing = false
    @State private var check = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !whenReadyOnly {
                Label(status.label, systemImage: status == .ready ? "checkmark.circle.fill" : "sparkles")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Color.lagoon)
                Text(status.guide).font(.footnote).foregroundStyle(Color.muted)
            }
            if status == .ready {
                Button { showing = true } label: {
                    Label("Ask Apple Intelligence on this iPhone", systemImage: "sparkles")
                        .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                }.buttonStyle(.borderless).sheet(isPresented: $showing) { PrivateQuestion() }
            } else if !whenReadyOnly {
                Link(destination: URL(string: "https://support.apple.com/121115")!) {
                    Label("Apple’s setup guide", systemImage: "arrow.up.right").frame(minHeight: 44)
                }.buttonStyle(.borderless).font(.subheadline.weight(.medium))
                Button {
                    check += 1
                } label: {
                    Label("Check again", systemImage: "arrow.clockwise").frame(minHeight: 44)
                }.buttonStyle(.borderless).font(.subheadline.weight(.medium))
            }
        }.task(id: phase == .active ? check : nil) {
            guard phase == .active else { return }
            status = PhoneModel.current
            while status == .preparing && !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
                status = PhoneModel.current
            }
        }
    }
}

private struct PrivateQuestion: View {
    @Environment(\.dismiss) private var dismiss
    @State private var question = ""
    @State private var answer = ""
    @State private var pending: String?
    @State private var failure = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Label("Apple Intelligence", systemImage: "sparkles")
                        .font(.title2.bold()).foregroundStyle(Color.lagoon)
                    Text("Each question stays on this iPhone. For actions or chat history, use Luma in your workspace.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                    TextField("Ask a question…", text: $question, axis: .vertical)
                        .lineLimit(3...8).textFieldStyle(.roundedBorder).disabled(pending != nil)
                    if question.utf16.count > 2000 {
                        Text("Use up to 2,000 characters.").font(.footnote).foregroundStyle(.red)
                    }
                    if pending != nil {
                        HStack {
                            ProgressView("Answering…")
                            Spacer()
                            Button("Stop") { pending = nil }
                        }
                    } else {
                        Button("Ask on this iPhone") {
                            answer = ""
                            failure = false
                            pending = question
                        }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                            .disabled(question.utf16.count > 2000 || question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    if failure {
                        Text("Apple Intelligence couldn’t answer. Your question stayed on this iPhone.")
                            .font(.callout).foregroundStyle(Color.muted)
                    }
                    if !answer.isEmpty { Text(verbatim: answer).textSelection(.enabled) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(22)
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Private question").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
            .task(id: pending) {
                guard let input = pending else { return }
                do {
                    let value = try await PhoneModel.answer(input)
                    guard !Task.isCancelled else { return }
                    answer = value
                    failure = value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                } catch {
                    guard !Task.isCancelled else { return }
                    failure = true
                }
                pending = nil
            }
        }
    }
}
#endif

/// Monotonic timing keeps rapid refreshes and clock changes from producing bursts.
struct ResourceSampler {
    private var last: ContinuousClock.Instant?
    private var previous: [UInt32]?

    mutating func sample(at now: ContinuousClock.Instant = .now) -> [String: Double]? {
        if let last {
            let age = last.duration(to: now)
            guard age >= .seconds(10) else { return nil }
            if age > .seconds(30) { previous = nil }
        }
        last = now

        let system = ProcessInfo.processInfo
        var result = ["cores": Double(system.activeProcessorCount)]
        let memory = Double(system.physicalMemory)
        if memory > 0 { result["memoryTotalBytes"] = memory }
        let host = mach_host_self()
        guard host != MACH_PORT_NULL else { previous = nil; return result }
        defer { mach_port_deallocate(mach_task_self_, host) }

        let ticks = Self.cpuTicks(host)
        if let previous, let ticks { result["cpuPercent"] = Self.load(from: previous, to: ticks) }
        previous = ticks
        if memory > 0, let available = Self.availableMemory(host), available <= memory {
            result["memoryAvailableBytes"] = available
        }
        return result
    }

    static func load(from start: [UInt32], to end: [UInt32]) -> Double? {
        guard start.count == Int(CPU_STATE_MAX), end.count == start.count else { return nil }
        var total = 0.0
        for index in start.indices {
            guard end[index] >= start[index] else { return nil }
            total += Double(end[index] - start[index])
        }
        guard total > 0 else { return nil }
        let idle = Int(CPU_STATE_IDLE)
        return 100 * (1 - Double(end[idle] - start[idle]) / total)
    }

    private static func cpuTicks(_ host: host_t) -> [UInt32]? {
        var usage = host_cpu_load_info_data_t()
        let length = MemoryLayout.size(ofValue: usage) / MemoryLayout<integer_t>.size
        var count = mach_msg_type_number_t(length)
        let status = withUnsafeMutablePointer(to: &usage) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: length) {
                host_statistics(host, HOST_CPU_LOAD_INFO, $0, &count)
            }
        }
        guard status == KERN_SUCCESS, count == length else { return nil }
        let ticks = usage.cpu_ticks
        return [ticks.0, ticks.1, ticks.2, ticks.3]
    }

    private static func availableMemory(_ host: host_t) -> Double? {
        var stats = vm_statistics64_data_t()
        let length = MemoryLayout.size(ofValue: stats) / MemoryLayout<integer_t>.size
        var count = mach_msg_type_number_t(length)
        let status = withUnsafeMutablePointer(to: &stats) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: length) {
                host_statistics64(host, HOST_VM_INFO64, $0, &count)
            }
        }
        guard status == KERN_SUCCESS, count == length else { return nil }
        // Free pages include speculative pages. Purgeable pages can also be released.
        return (Double(stats.free_count) + Double(stats.purgeable_count)) * Double(getpagesize())
    }
}
