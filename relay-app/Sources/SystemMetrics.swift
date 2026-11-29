import Foundation
import Darwin

/// Small on-demand samples: no subprocesses and no process-tree scanning.
final class SystemMetrics {
    private var previousCPU: [UInt64]?

    func sample(path: String) -> [String: Any] {
        var result: [String: Any] = ["available": true, "sampledAt": now(), "memoryTotalBytes": ProcessInfo.processInfo.physicalMemory]
        var cpu = host_cpu_load_info()
        var cpuCount = mach_msg_type_number_t(MemoryLayout<host_cpu_load_info>.size / MemoryLayout<integer_t>.size)
        let cpuStatus = withUnsafeMutablePointer(to: &cpu) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(cpuCount)) {
                host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, $0, &cpuCount)
            }
        }
        if cpuStatus == KERN_SUCCESS {
            let ticks = [UInt64(cpu.cpu_ticks.0), UInt64(cpu.cpu_ticks.1), UInt64(cpu.cpu_ticks.2), UInt64(cpu.cpu_ticks.3)]
            if let last = previousCPU, zip(ticks, last).allSatisfy({ $0 >= $1 }) {
                let delta = zip(ticks, last).map { $0 - $1 }
                let total = delta.reduce(0, +)
                if total > 0 { result["cpuPercent"] = 100 * Double(total - delta[2]) / Double(total) }
            }
            previousCPU = ticks
        }
        var vm = vm_statistics64()
        var vmCount = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.size / MemoryLayout<integer_t>.size)
        let vmStatus = withUnsafeMutablePointer(to: &vm) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(vmCount)) {
                host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &vmCount)
            }
        }
        if vmStatus == KERN_SUCCESS {
            // Active + wired + compressed memory, excluding reclaimable inactive/cache pages.
            let pages = UInt64(vm.active_count) + UInt64(vm.wire_count) + UInt64(vm.compressor_page_count)
            result["memoryUsedBytes"] = pages * UInt64(vm_kernel_page_size)
        }
        var process = mach_task_basic_info()
        var processCount = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<integer_t>.size)
        let processStatus = withUnsafeMutablePointer(to: &process) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(processCount)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &processCount)
            }
        }
        if processStatus == KERN_SUCCESS { result["relayResidentBytes"] = process.resident_size }
        if let disk = try? FileManager.default.attributesOfFileSystem(forPath: path) {
            result["diskFreeBytes"] = disk[.systemFreeSize]
            result["diskTotalBytes"] = disk[.systemSize]
        }
        return result
    }
}
