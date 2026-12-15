import Darwin
import Foundation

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
