import Foundation
import Capacitor
import CoreML
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import StableDiffusion

/// On-device image generation with Apple's Core ML Stable Diffusion (ml-stable-diffusion 1.1.1).
/// Ported from ZinoAgent 2.0. Accepts compiled model folders (TextEncoder/Unet/VAEDecoder .mlmodelc).
@objc(ZinoDiffusionPlugin)
public class ZinoDiffusionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZinoDiffusionPlugin"
    public let jsName = "ZinoDiffusion"
    public let pluginMethods: [CAPPluginMethod] = ["runtimeInfo", "inspect", "load", "unload", "generate", "cancel"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let queue = DispatchQueue(label: "zino.diffusion", qos: .userInitiated)
    private var pipeline: StableDiffusionPipelineProtocol?
    private var isXL = false
    private let lock = NSLock()
    private var cancelled = false

    @objc func runtimeInfo(_ call: CAPPluginCall) { call.resolve(["compiledIn": true]) }

    static func resourceDir(_ url: URL) -> URL {
        let fm = FileManager.default
        if fm.fileExists(atPath: url.appendingPathComponent("vocab.json").path) { return url }
        if let e = fm.enumerator(at: url, includingPropertiesForKeys: nil) {
            for case let c as URL in e where c.lastPathComponent == "vocab.json" { return c.deletingLastPathComponent() }
        }
        return url
    }

    static func inspectDir(_ folder: URL) -> [String: Any] {
        let dir = resourceDir(folder)
        let fm = FileManager.default
        func has(_ n: String) -> Bool { fm.fileExists(atPath: dir.appendingPathComponent(n).path) }
        var missing: [String] = []
        if !has("TextEncoder.mlmodelc") { missing.append("TextEncoder.mlmodelc") }
        if !(has("Unet.mlmodelc") || (has("UnetChunk1.mlmodelc") && has("UnetChunk2.mlmodelc"))) { missing.append("Unet.mlmodelc") }
        if !has("VAEDecoder.mlmodelc") { missing.append("VAEDecoder.mlmodelc") }
        if !has("vocab.json") { missing.append("vocab.json") }
        if !has("merges.txt") { missing.append("merges.txt") }
        let xl = has("TextEncoder2.mlmodelc")
        return [
            "id": folder.lastPathComponent, "name": folder.lastPathComponent, "path": AppStorage.relative(folder), "valid": missing.isEmpty, "missing": missing,
            "isXL": xl, "supportsImageToImage": has("VAEEncoder.mlmodelc"), "nativeSize": xl ? 1024 : 512, "sizeBytes": AppStorage.size(of: folder),
            "estimatedRamBytes": xl ? 4_600_000_000 : 2_600_000_000
        ]
    }

    @objc func inspect(_ call: CAPPluginCall) {
        runAsync(call) { Self.inspectDir(try AppStorage.url(call.getString("path") ?? "")) }
    }

    @objc func load(_ call: CAPPluginCall) {
        let path: URL
        do { path = try AppStorage.url(call.getString("path") ?? "") } catch { call.fail(error); return }
        queue.async {
            let info = Self.inspectDir(path)
            guard info["valid"] as? Bool == true else {
                call.fail(ZinoError(.unsupportedModel, "Missing Core ML files: \((info["missing"] as? [String] ?? []).joined(separator: ", "))")); return
            }
            do {
                self.pipeline?.unloadResources()
                self.pipeline = nil
                let cfg = MLModelConfiguration()
                cfg.computeUnits = .cpuAndNeuralEngine
                let dir = Self.resourceDir(path)
                let xl = info["isXL"] as? Bool ?? false
                let p: StableDiffusionPipelineProtocol = xl
                    ? try StableDiffusionXLPipeline(resourcesAt: dir, configuration: cfg, reduceMemory: true)
                    : try StableDiffusionPipeline(resourcesAt: dir, controlNet: [], configuration: cfg, disableSafety: false, reduceMemory: true)
                try p.loadResources()
                self.pipeline = p
                self.isXL = xl
                call.resolve()
            } catch {
                call.fail(ZinoError(.modelLoadFailed, "Core ML Stable Diffusion failed to load: \(error.localizedDescription)"))
            }
        }
    }

    @objc func unload(_ call: CAPPluginCall) {
        queue.async {
            self.pipeline?.unloadResources()
            self.pipeline = nil
            call.resolve()
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        lock.lock(); cancelled = true; lock.unlock()
        call.resolve()
    }

    private func isCancelled() -> Bool { lock.lock(); defer { lock.unlock() }; return cancelled }

    @objc func generate(_ call: CAPPluginCall) {
        let requestId = call.getString("requestId") ?? ""
        lock.lock(); cancelled = false; lock.unlock()
        queue.async {
            guard let pipeline = self.pipeline else { call.fail(ZinoError(.modelNotLoaded, "No Core ML diffusion model is loaded.")); return }
            do {
                var cfg = PipelineConfiguration(prompt: call.getString("prompt") ?? "")
                cfg.negativePrompt = call.getString("negativePrompt") ?? ""
                cfg.stepCount = max(1, min(80, call.getInt("steps") ?? 25))
                cfg.guidanceScale = Float(call.getDouble("guidance") ?? 7.5)
                cfg.imageCount = 1
                let seed = UInt32(truncatingIfNeeded: call.getInt("seed") ?? Int.random(in: 0..<Int(Int32.max)))
                cfg.seed = seed
                cfg.schedulerType = .dpmSolverMultistepScheduler
                cfg.disableSafety = false
                if self.isXL {
                    cfg.encoderScaleFactor = 0.13025
                    cfg.decoderScaleFactor = 0.13025
                }
                if let initPath = call.getString("initImagePath"), let u = try? AppStorage.url(initPath),
                   let src = CGImageSourceCreateWithURL(u as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) {
                    cfg.startingImage = img
                    cfg.strength = Float(call.getDouble("strength") ?? 0.6)
                }
                let images = try pipeline.generateImages(configuration: cfg) { progress in
                    self.notifyListeners("progress", data: ["requestId": requestId, "step": progress.step, "total": progress.stepCount])
                    return !self.isCancelled()
                }
                if self.isCancelled() { throw ZinoError(.cancelled, "Cancelled") }
                guard let first = images.first, let cg = first else {
                    throw ZinoError(.unknown, "No image was produced (the model's safety checker may have filtered it).")
                }
                let out = try AppStorage.url(call.getString("outputPath") ?? "tmp/\(UUID().uuidString).png")
                try AppStorage.ensureParent(out)
                guard let dest = CGImageDestinationCreateWithURL(out as CFURL, UTType.png.identifier as CFString, 1, nil) else { throw ZinoError(.unknown, "PNG encoder unavailable.") }
                CGImageDestinationAddImage(dest, cg, nil)
                guard CGImageDestinationFinalize(dest) else { throw ZinoError(.unknown, "Could not write PNG.") }
                call.resolve(["path": AppStorage.relative(out), "width": cg.width, "height": cg.height, "seed": Int(seed)])
            } catch { call.fail(error) }
        }
    }
}
