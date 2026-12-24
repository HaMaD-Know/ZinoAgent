import Foundation
import Capacitor
import AVFoundation
import CoreGraphics
import ImageIO
import UIKit
import UniformTypeIdentifiers
import Vision
import ZinoGen
import ZinoTrellis
import os

/// On-device images, video and 3D from GGUF / safetensors files, through ZinoGen.framework
/// (stable-diffusion.cpp and a TripoSR port) and ZinoTrellis.framework (TRELLIS.2). A model is opened for one generation and closed
/// again, so nothing stays in memory between generations.
@objc(ZinoGgufGenPlugin)
public class ZinoGgufGenPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZinoGgufGenPlugin"
    public let jsName = "ZinoGgufGen"
    public let pluginMethods: [CAPPluginMethod] = ["runtimeInfo", "inspectFile", "generate", "cancel"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let queue = DispatchQueue(label: "zino.ggufgen", qos: .userInitiated)
    private let lock = NSLock()
    private var job: Job?

    /// State of one generation, handed to the C callbacks.
    private final class Job {
        let id: String
        let notify: ([String: Any]) -> Void
        var onFrame: ((zg_image, Int, Int) throws -> Void)?
        var error: Error?
        private(set) var peakBytes: Int64 = 0
        private var last = ("", Date.distantPast)
        private let lock = NSLock()
        private var stop = false
        private var engine: OpaquePointer?

        init(id: String, notify: @escaping ([String: Any]) -> Void) {
            self.id = id
            self.notify = notify
        }

        var cancelled: Bool { lock.lock(); defer { lock.unlock() }; return stop }

        func setEngine(_ e: OpaquePointer?) { lock.lock(); engine = e; lock.unlock() }

        func cancel() {
            lock.lock()
            stop = true
            if let engine { zg_cancel(engine) }
            lock.unlock()
        }

        func progress(_ stage: String, _ done: Int64, _ total: Int64) -> Bool {
            peakBytes = max(peakBytes, ZinoResourcesPlugin.footprint())
            let now = Date()
            if stage != last.0 || done == total || now.timeIntervalSince(last.1) > 0.25 {
                last = (stage, now)
                notify(["requestId": id, "stage": stage, "done": done, "total": total])
            }
            return !cancelled
        }

        var pointer: UnsafeMutableRawPointer { Unmanaged.passUnretained(self).toOpaque() }
        static func from(_ p: UnsafeMutableRawPointer?) -> Job { Unmanaged<Job>.fromOpaque(p!).takeUnretainedValue() }
    }

    private static let onProgress: zg_progress_cb = { stage, done, total, user in
        Job.from(user).progress(stage.map { String(cString: $0) } ?? "", done, total)
    }
    private static let onFrame: zg_frame_cb = { frame, index, count, _, user in
        let job = Job.from(user)
        guard let frame, !job.cancelled else { return false }
        do {
            try job.onFrame?(frame.pointee, Int(index), Int(count))
            return true
        } catch {
            job.error = error
            return false
        }
    }

    @objc func runtimeInfo(_ call: CAPPluginCall) {
        call.resolve(["compiledIn": true, "gpu": zg_has_gpu(), "engine": String(cString: zg_engine_version())])
    }

    /// Reads names and shapes only. What the file is for is decided in src/services/local-models/roles.ts.
    @objc func inspectFile(_ call: CAPPluginCall) {
        runAsync(call) {
            let url = try AppStorage.url(try call.requireString("path"))
            if url.pathExtension.lowercased() == "safetensors" {
                return ["container": "safetensors", "architecture": "", "sizeBytes": AppStorage.size(of: url), "tensors": try SafetensorsReader.read(url)]
            }
            let g = try GGUFReader.read(url, withTensors: true)
            var out: [String: Any] = ["container": "gguf", "architecture": g.architecture, "sizeBytes": g.sizeBytes, "tensors": g.tensors]
            if let n = g.name { out["name"] = n }
            if let c = g.config { out["config"] = c }
            if let t = g.mainType { out["mainType"] = t }
            return out
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        lock.lock()
        let j = job
        lock.unlock()
        if let j, call.getString("requestId").map({ $0 == j.id }) ?? true { j.cancel() }
        call.resolve()
    }

    @objc func generate(_ call: CAPPluginCall) {
        queue.async {
            let j = Job(id: call.getString("requestId") ?? "") { [weak self] in self?.notifyListeners("progress", data: $0) }
            self.lock.lock(); self.job = j; self.lock.unlock()
            // Generation takes minutes: a sleeping screen would suspend the app and stop the GPU.
            DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = true }
            defer {
                self.lock.lock(); self.job = nil; self.lock.unlock()
                DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = false }
            }
            do {
                let start = Date()
                let out = try AppStorage.url(try call.requireString("outputPath"))
                try AppStorage.ensureParent(out)
                var result: [String: Any]
                switch call.getString("kind") {
                case "mesh": result = try self.mesh(call, j, out)
                case "video": result = try self.pictures(call, j, out, video: true)
                default: result = try self.pictures(call, j, out, video: false)
                }
                result["path"] = AppStorage.relative(out)
                result["seconds"] = Date().timeIntervalSince(start)
                result["peakMemoryBytes"] = j.peakBytes
                call.resolve(result)
            } catch {
                call.fail(j.cancelled ? ZinoError(.cancelled, "Cancelled") : error)
            }
        }
    }

    private func check(_ status: zg_status, _ job: Job, _ message: String? = nil) throws {
        if status == ZG_OK { return }
        if let e = job.error { throw e }
        let text = message ?? String(cString: zg_last_error())
        switch status {
        case ZG_CANCELLED: throw ZinoError(.cancelled, "Cancelled")
        case ZG_OUT_OF_MEMORY: throw ZinoError(.insufficientMemory, "Not enough memory. \(text)")
        case ZG_LOAD_FAILED: throw ZinoError(.modelLoadFailed, text)
        case ZG_INVALID: throw ZinoError(.invalidArgument, text)
        default: throw ZinoError(.unknown, text)
        }
    }

    // MARK: images and video

    private func pictures(_ call: CAPPluginCall, _ job: Job, _ out: URL, video: Bool) throws -> [String: Any] {
        var held: [UnsafeMutablePointer<CChar>] = []
        defer { held.forEach { free($0) } }
        func c(_ s: String?) -> UnsafePointer<CChar>? {
            guard let s, let p = strdup(s) else { return nil }
            held.append(p)
            return UnsafePointer(p)
        }
        let files = call.getObject("files") ?? [:]
        func file(_ role: String) throws -> UnsafePointer<CChar>? {
            guard let rel = files[role] as? String else { return nil }
            let u = try AppStorage.url(rel)
            guard FileManager.default.fileExists(atPath: u.path) else { throw ZinoError(.notFound, "The file \(u.lastPathComponent) is missing. Import it again.") }
            return c(u.path)
        }

        var m = zg_model()
        m.checkpoint = try file("checkpoint")
        m.diffusion = try file("diffusion")
        m.high_noise_diffusion = try file("highNoise")
        m.clip_l = try file("clipL")
        m.clip_g = try file("clipG")
        m.t5 = try file("t5")
        m.llm = try file("llm")
        m.clip_vision = try file("clipVision")
        m.vae = try file("vae")
        m.tiny_vae = try file("tinyVae")
        m.gpu = call.getBool("gpu") ?? true
        // Leave a margin for the app itself; iPadOS closes apps that cross their limit.
        m.memory_gb = max(1, Float(os_proc_available_memory()) / Float(1 << 30) * 0.8)

        guard job.progress("loading", 0, 0) else { throw ZinoError(.cancelled, "Cancelled") }
        var engine: OpaquePointer?
        try check(zg_open(&m, &engine), job)
        job.setEngine(engine)
        defer {
            job.setEngine(nil)
            zg_close(engine)
        }
        guard video ? zg_can_make_video(engine) : zg_can_make_images(engine) else {
            throw ZinoError(.unsupportedModel, "This model (\(String(cString: zg_family(engine)))) cannot make \(video ? "video" : "images").")
        }

        let seed = Int64(call.getInt("seed") ?? Int.random(in: 0..<Int(Int32.max)))
        var r = zg_request()
        r.prompt = c(call.getString("prompt") ?? "")
        r.negative_prompt = c(call.getString("negativePrompt"))
        r.width = Int32(max(64, min(2048, call.getInt("width") ?? 512)))
        r.height = Int32(max(64, min(2048, call.getInt("height") ?? 512)))
        r.steps = Int32(max(0, min(100, call.getInt("steps") ?? 0)))
        r.guidance = Float(call.getDouble("guidance") ?? -1)
        r.seed = seed
        r.sampler = c(call.getString("sampler"))
        r.tiled_decode = call.getBool("tiledDecode") ?? true
        r.frames = Int32(max(1, min(161, call.getInt("frames") ?? 17)))
        r.fps = Int32(max(1, min(60, call.getInt("fps") ?? 16)))
        r.flow_shift = Float(call.getDouble("flowShift") ?? 0)

        var initPixels: [UInt8] = []
        if let p = call.getString("initImagePath") {
            initPixels = try Self.rgb(try AppStorage.url(p), width: Int(r.width), height: Int(r.height))
            r.strength = Float(call.getDouble("strength") ?? 0.6)
        }

        var size = (0, 0)
        var frames = 0
        var movie: MovieWriter?
        job.onFrame = { image, _, count in
            size = (Int(image.width), Int(image.height))
            frames += 1
            if video {
                if movie == nil { movie = try MovieWriter(url: out, width: size.0, height: size.1, fps: Int(r.fps)) }
                try movie!.add(image)
                _ = job.progress("saving", Int64(frames), Int64(count))
            } else if frames == 1 {
                try Self.writePNG(image, to: out)
            }
        }
        let status: zg_status = initPixels.withUnsafeBufferPointer { px in
            if !px.isEmpty { r.`init` = zg_image(rgb: px.baseAddress, width: r.width, height: r.height) }
            return video ? zg_make_video(engine, &r, Self.onProgress, Self.onFrame, job.pointer)
                         : zg_make_image(engine, &r, Self.onProgress, Self.onFrame, job.pointer)
        }
        job.onFrame = nil
        do { try check(status, job) } catch {
            movie?.discard()
            throw error
        }
        try movie?.finish()
        return ["width": size.0, "height": size.1, "seed": seed, "frames": frames, "fps": Int(r.fps)]
    }

    static func writePNG(_ image: zg_image, to url: URL) throws {
        let w = Int(image.width), h = Int(image.height)
        let data = Data(bytes: image.rgb, count: w * h * 3)
        guard let provider = CGDataProvider(data: data as CFData),
              let cg = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 24, bytesPerRow: w * 3, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                               bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
        else { throw ZinoError(.unknown, "Could not create the PNG.") }
        CGImageDestinationAddImage(dest, cg, nil)
        guard CGImageDestinationFinalize(dest) else { throw ZinoError(.insufficientStorage, "Could not write the PNG.") }
    }

    /// Upright picture, at most `maxSide` pixels on its longer side.
    static func loadImage(_ url: URL, maxSide: Int) throws -> CGImage {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: maxSide
        ]
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), let img = CGImageSourceCreateThumbnailAtIndex(src, 0, options as CFDictionary) else {
            throw ZinoError(.unsupportedFormat, "The input picture could not be read.")
        }
        return img
    }

    /// 8-bit RGBA with premultiplied alpha; the picture fills `w` x `h`, cropped evenly if needed.
    static func rgba(_ img: CGImage, width w: Int, height h: Int) throws -> [UInt8] {
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ok = px.withUnsafeMutableBytes { buf -> Bool in
            guard let ctx = CGContext(data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            let s = max(CGFloat(w) / CGFloat(img.width), CGFloat(h) / CGFloat(img.height))
            let dw = CGFloat(img.width) * s, dh = CGFloat(img.height) * s
            ctx.interpolationQuality = .high
            ctx.draw(img, in: CGRect(x: (CGFloat(w) - dw) / 2, y: (CGFloat(h) - dh) / 2, width: dw, height: dh))
            return true
        }
        guard ok else { throw ZinoError(.insufficientMemory, "Not enough memory for the input picture.") }
        return px
    }

    static func rgb(_ url: URL, width: Int, height: Int) throws -> [UInt8] {
        let px = try rgba(try loadImage(url, maxSide: 2048), width: width, height: height)
        var out = [UInt8](repeating: 0, count: width * height * 3)
        for i in 0..<(width * height) {
            out[i * 3] = px[i * 4]
            out[i * 3 + 1] = px[i * 4 + 1]
            out[i * 3 + 2] = px[i * 4 + 2]
        }
        return out
    }

    // MARK: 3D

    private func mesh(_ call: CAPPluginCall, _ job: Job, _ out: URL) throws -> [String: Any] {
        let files = call.getObject("files") ?? [:]
        func path(_ role: String) throws -> String? {
            guard let rel = files[role] as? String else { return nil }
            let u = try AppStorage.url(rel)
            guard FileManager.default.fileExists(atPath: u.path) else { throw ZinoError(.notFound, "The file \(u.lastPathComponent) is missing. Import it again.") }
            return u.path
        }
        guard let model = try path("mesh") else { throw ZinoError(.invalidArgument, "No 3D model file.") }
        guard job.progress("removing background", 0, 0) else { throw ZinoError(.cancelled, "Cancelled") }
        let picture = try Self.loadImage(try AppStorage.url(try call.requireString("initImagePath")), maxSide: 1024)
        let w = Int32(picture.width), h = Int32(picture.height)
        let px = try Self.cutOut(picture, removeBackground: call.getBool("removeBackground") ?? true)
        let gpu = call.getBool("gpu") ?? true

        // Every C string stays valid until the engine returns.
        var held: [UnsafeMutablePointer<CChar>] = []
        defer { held.forEach { free($0) } }
        func c(_ s: String?) -> UnsafePointer<CChar>? {
            guard let s, let p = strdup(s) else { return nil }
            held.append(p)
            return UnsafePointer(p)
        }

        if let structure = try path("structure") {
            var r = zt_request()
            r.image_encoder = c(try path("imageEncoder"))
            r.structure_flow = c(structure)
            r.structure_decoder = c(try path("structureDecoder"))
            r.shape_flow = c(model)
            r.shape_decoder = c(try path("shapeDecoder"))
            r.texture_flow = c(try path("texture"))
            r.texture_decoder = c(try path("textureDecoder"))
            r.width = w
            r.height = h
            r.steps = Int32(max(0, min(50, call.getInt("steps") ?? 0)))
            r.seed = UInt32(truncatingIfNeeded: call.getInt("seed") ?? Int.random(in: 0..<Int(Int32.max)))
            r.triangles = Int32(max(0, min(300_000, call.getInt("triangles") ?? 0)))
            r.texture_size = Int32(max(0, min(4096, call.getInt("textureSize") ?? 0)))
            r.gpu = gpu
            r.output_glb = c(out.path)
            var info = zt_info()
            let status: zt_status = px.withUnsafeBufferPointer { p in
                r.rgba = p.baseAddress
                return zt_make_mesh(&r, Self.onProgress, job.pointer, &info)
            }
            try check(zg_status(rawValue: status.rawValue), job, String(cString: zt_last_error()))
            return ["vertices": Int(info.vertices), "triangles": Int(info.triangles), "seed": Int(r.seed)]
        }

        var r = zg_mesh_request()
        r.model_path = c(model)
        r.output_glb = c(out.path)
        r.width = w
        r.height = h
        r.resolution = Int32(call.getInt("resolution") ?? 256)
        r.gpu = gpu
        var info = zg_mesh_info()
        let status: zg_status = px.withUnsafeBufferPointer { p in
            r.rgba = p.baseAddress
            return zg_make_mesh(&r, Self.onProgress, job.pointer, &info)
        }
        try check(status, job)
        return ["vertices": Int(info.vertices), "triangles": Int(info.triangles)]
    }

    /// Straight-alpha RGBA. Keeps existing transparency; otherwise finds the subject with Apple's Vision framework.
    static func cutOut(_ img: CGImage, removeBackground: Bool) throws -> [UInt8] {
        let w = img.width, h = img.height
        var px = try rgba(img, width: w, height: h)
        if stride(from: 3, to: px.count, by: 4).contains(where: { px[$0] < 255 }) {
            for i in stride(from: 0, to: px.count, by: 4) where px[i + 3] > 0 && px[i + 3] < 255 {
                let a = Int(px[i + 3])
                for c in 0..<3 { px[i + c] = UInt8(min(255, (Int(px[i + c]) * 255 + a / 2) / a)) }
            }
            return px
        }
        guard removeBackground else { return px }
        let request = VNGenerateForegroundInstanceMaskRequest()
        let handler = VNImageRequestHandler(cgImage: img)
        do { try handler.perform([request]) } catch {
            throw ZinoError(.unsupportedFeature, "Background removal failed: \(error.localizedDescription) Turn it off to use the whole picture.")
        }
        guard let found = request.results?.first, !found.allInstances.isEmpty else {
            throw ZinoError(.invalidArgument, "No clear subject was found in the picture. Use a picture of one object, or turn background removal off.")
        }
        let mask = try found.generateScaledMaskForImage(forInstances: found.allInstances, from: handler)
        CVPixelBufferLockBaseAddress(mask, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
        let mw = CVPixelBufferGetWidth(mask), mh = CVPixelBufferGetHeight(mask), stride = CVPixelBufferGetBytesPerRow(mask)
        guard let base = CVPixelBufferGetBaseAddress(mask), CVPixelBufferGetPixelFormatType(mask) == kCVPixelFormatType_OneComponent32Float else {
            throw ZinoError(.unknown, "Background removal returned an unexpected format.")
        }
        for y in 0..<h {
            let row = base.advanced(by: min(mh - 1, y * mh / h) * stride).assumingMemoryBound(to: Float.self)
            for x in 0..<w { px[(y * w + x) * 4 + 3] = UInt8(max(0, min(1, row[min(mw - 1, x * mw / w)])) * 255) }
        }
        return px
    }
}

/// Writes RGB frames as an H.264 MP4.
private final class MovieWriter {
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private let adaptor: AVAssetWriterInputPixelBufferAdaptor
    private let fps: Int32
    private var index: Int64 = 0

    init(url: URL, width: Int, height: Int, fps: Int) throws {
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: max(2_000_000, width * height * fps / 3)]
        ])
        input.expectsMediaDataInRealTime = false
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height
        ])
        self.fps = Int32(fps)
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? ZinoError(.unknown, "The video file could not be created.") }
        writer.startSession(atSourceTime: .zero)
    }

    func add(_ image: zg_image) throws {
        while !input.isReadyForMoreMediaData {
            guard writer.status == .writing else { throw writer.error ?? ZinoError(.unknown, "The video encoder stopped.") }
            Thread.sleep(forTimeInterval: 0.005)
        }
        var buffer: CVPixelBuffer?
        guard let pool = adaptor.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer) == kCVReturnSuccess, let buffer else {
            throw ZinoError(.insufficientMemory, "Not enough memory to encode the video.")
        }
        CVPixelBufferLockBaseAddress(buffer, [])
        let dst = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(buffer), w = Int(image.width), src = image.rgb!
        for y in 0..<Int(image.height) {
            let d = dst + y * stride, s = src + y * w * 3
            for x in 0..<w {
                d[x * 4] = s[x * 3 + 2]
                d[x * 4 + 1] = s[x * 3 + 1]
                d[x * 4 + 2] = s[x * 3]
                d[x * 4 + 3] = 255
            }
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        guard adaptor.append(buffer, withPresentationTime: CMTime(value: index, timescale: fps)) else {
            throw writer.error ?? ZinoError(.unknown, "A video frame could not be saved.")
        }
        index += 1
    }

    func finish() throws {
        input.markAsFinished()
        writer.endSession(atSourceTime: CMTime(value: index, timescale: fps))
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        guard writer.status == .completed else { throw writer.error ?? ZinoError(.unknown, "The video could not be saved.") }
    }

    func discard() { writer.cancelWriting() }
}
