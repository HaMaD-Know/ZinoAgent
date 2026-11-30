import Foundation
import Capacitor
import CoreML

/// Inspects on-device 3D / video generation packages. A package is a folder with a
/// `zino-model.json` manifest and compiled Core ML models. iPadOS cannot run most desktop
/// (PyTorch/CUDA) 3D or video generators, so anything else is reported as unsupported — never faked.
@objc(ZinoGenModelsPlugin)
public class ZinoGenModelsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZinoGenModelsPlugin"
    public let jsName = "ZinoGenModels"
    public let pluginMethods: [CAPPluginMethod] = ["inspect", "generate"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private struct Manifest: Decodable {
        let schema: String?
        let kind: String
        let name: String
        let architecture: String
        let runtime: String
        let entry: String?
    }

    @objc func inspect(_ call: CAPPluginCall) {
        runAsync(call) {
            let folder = try AppStorage.url(call.getString("path") ?? "")
            let kind = call.getString("kind") ?? "threeD"
            let fm = FileManager.default
            var reasons: [String] = []
            var name = folder.lastPathComponent
            var arch = "unknown"
            var runtime = "unknown"
            var valid = false
            let runnable = false
            let manifestURL = (fm.enumerator(at: folder, includingPropertiesForKeys: nil)?.allObjects as? [URL])?.first { $0.lastPathComponent == "zino-model.json" }
            if let mu = manifestURL, let d = try? Data(contentsOf: mu), let m = try? JSONDecoder().decode(Manifest.self, from: d) {
                name = m.name
                arch = m.architecture
                runtime = m.runtime
                valid = m.kind == kind
                if !valid { reasons.append("Manifest declares kind “\(m.kind)”, not \(kind).") }
                let hasCoreML = (fm.enumerator(at: folder, includingPropertiesForKeys: nil)?.allObjects as? [URL])?.contains { ["mlmodelc", "mlpackage"].contains($0.pathExtension) } ?? false
                if runtime != "coreml" { reasons.append("Runtime “\(runtime)” cannot run on iPadOS; only Core ML packages can.") }
                else if !hasCoreML { reasons.append("No compiled Core ML model (.mlmodelc) found in the package.") }
                else {
                    reasons.append("No built-in adapter exists yet for architecture “\(arch)”. The package is stored but cannot be executed on this device.")
                }
            } else {
                let files = (fm.enumerator(at: folder, includingPropertiesForKeys: nil)?.allObjects as? [URL]) ?? []
                let exts = Set(files.map { $0.pathExtension.lowercased() })
                if exts.contains("safetensors") || exts.contains("ckpt") || exts.contains("pt") || exts.contains("pth") {
                    reasons.append("This is a desktop PyTorch/safetensors model. It needs CUDA/PyTorch and cannot run on iPadOS. Use an online \(kind == "threeD" ? "3D" : "video") provider instead.")
                } else {
                    reasons.append("No zino-model.json manifest found; the package format is not recognised.")
                }
            }
            return ["valid": valid, "kind": kind, "name": name, "architecture": arch, "runtime": runtime, "sizeBytes": AppStorage.size(of: folder), "reasons": reasons, "runnable": runnable]
        }
    }

    @objc func generate(_ call: CAPPluginCall) {
        call.fail(ZinoError(.unsupportedModel, "On-device \(call.getString("kind") == "video" ? "video" : "3D") generation has no runnable adapter for this package on iPadOS. Choose an online provider in the studio."))
    }
}
