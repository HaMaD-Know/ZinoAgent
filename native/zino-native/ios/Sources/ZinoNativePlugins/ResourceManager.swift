import Foundation
import Capacitor
import UIKit
import os

/// Device RAM, app footprint (phys_footprint), available memory (os_proc_available_memory),
/// memory-pressure and thermal notifications, storage. Ported from ZinoAgent 2.0.
@objc(ZinoResourcesPlugin)
public class ZinoResourcesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZinoResourcesPlugin"
    public let jsName = "ZinoResources"
    public let pluginMethods: [CAPPluginMethod] = ["snapshot", "clearCaches"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private var pressureSource: DispatchSourceMemoryPressure?
    private var pressure = "normal"

    override public func load() {
        let src = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: .main)
        src.setEventHandler { [weak self] in
            guard let self else { return }
            let d = src.data
            self.pressure = d.contains(.critical) ? "critical" : d.contains(.warning) ? "warning" : "normal"
            self.notifyListeners("pressure", data: ["level": self.pressure])
        }
        src.resume()
        pressureSource = src
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { [weak self] _ in
            self?.pressure = "critical"
            self?.notifyListeners("pressure", data: ["level": "critical"])
        }
        NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("thermal", data: ["state": Self.thermal()])
        }
    }

    static func thermal() -> String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
    }

    static func footprint() -> Int64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return kr == KERN_SUCCESS ? Int64(info.phys_footprint) : 0
    }

    static func model() -> String {
        var s = utsname()
        uname(&s)
        return withUnsafeBytes(of: &s.machine) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
    }

    @objc func snapshot(_ call: CAPPluginCall) {
        let p = ProcessInfo.processInfo
        let disk = AppStorage.freeSpace()
        call.resolve([
            "physicalMemory": Int64(p.physicalMemory), "appFootprint": Self.footprint(), "availableMemory": Int64(os_proc_available_memory()),
            "thermalState": Self.thermal(), "memoryPressure": pressure, "lowPowerMode": p.isLowPowerModeEnabled, "processorCount": p.activeProcessorCount,
            "deviceModel": Self.model(), "systemVersion": p.operatingSystemVersionString, "freeDiskBytes": disk.free, "totalDiskBytes": disk.total
        ])
    }

    /// Clears only temporary data (tmp/, imports staging, URL cache). Models and assets are untouched.
    @objc func clearCaches(_ call: CAPPluginCall) {
        runAsync(call, qos: .utility) {
            var freed: Int64 = 0
            for rel in ["tmp"] {
                if let u = try? AppStorage.url(rel), FileManager.default.fileExists(atPath: u.path) {
                    freed += AppStorage.size(of: u)
                    try? FileManager.default.removeItem(at: u)
                }
            }
            let sysTmp = FileManager.default.temporaryDirectory
            for f in (try? FileManager.default.contentsOfDirectory(at: sysTmp, includingPropertiesForKeys: nil)) ?? [] {
                freed += AppStorage.size(of: f)
                try? FileManager.default.removeItem(at: f)
            }
            URLCache.shared.removeAllCachedResponses()
            return ["freedBytes": freed]
        }
    }
}
