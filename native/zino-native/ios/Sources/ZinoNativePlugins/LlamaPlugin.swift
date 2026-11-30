import Foundation
import Capacitor
#if canImport(llama)
import llama
#endif

/// Offline GGUF inference with llama.cpp + Metal. One model at a time, serial worker queue,
/// per-request cancellation, KV prefix reuse, exact tokenizer counts and real benchmarks.
/// The llama.cpp C API usage is ported from ZinoAgent 2.0 (verified against tag b12020).
@objc(ZinoLlamaPlugin)
public class ZinoLlamaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZinoLlamaPlugin"
    public let jsName = "ZinoLlama"
    public let pluginMethods: [CAPPluginMethod] = ["runtimeInfo", "inspect", "load", "unload", "status", "generate", "cancel", "countTokens", "benchmark"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let queue = DispatchQueue(label: "zino.llama", qos: .userInitiated)
    private let cancelLock = NSLock()
    private var cancelled = Set<String>()
    private var loadedModelId: String?
    private var generating = false
    #if canImport(llama)
    private static var backendReady = false
    private var runtime: LlamaRuntime?
    #endif

    private func isCancelled(_ id: String) -> Bool {
        cancelLock.lock(); defer { cancelLock.unlock() }
        return cancelled.contains(id)
    }

    @objc func runtimeInfo(_ call: CAPPluginCall) {
        #if canImport(llama)
        #if targetEnvironment(simulator)
        call.resolve(["compiledIn": true, "metal": false])
        #else
        call.resolve(["compiledIn": true, "metal": llama_supports_gpu_offload()])
        #endif
        #else
        call.resolve(["compiledIn": false, "metal": false])
        #endif
    }

    @objc func inspect(_ call: CAPPluginCall) {
        runAsync(call) {
            let url = try AppStorage.url(call.getString("path") ?? "")
            guard FileManager.default.fileExists(atPath: url.path) else { throw ZinoError(.notFound, "Model file not found.") }
            let i = try GGUFReader.read(url)
            var out: [String: Any] = [
                "architecture": i.architecture, "hasChatTemplate": i.hasChatTemplate, "version": Int(i.version), "sizeBytes": i.sizeBytes
            ]
            if let v = i.name { out["name"] = v }
            if let v = i.sizeLabel { out["sizeLabel"] = v }
            if let v = i.fileType { out["fileType"] = v }
            if let v = i.contextLength { out["contextLength"] = v }
            if let v = i.blockCount { out["layerCount"] = v }
            if let v = i.embeddingLength { out["embeddingLength"] = v }
            if let v = i.headCount { out["headCount"] = v }
            if let v = i.headCountKv { out["headCountKv"] = v }
            return out
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        queue.async {
            #if canImport(llama)
            call.resolve(["loadedModelId": self.loadedModelId.map { $0 as Any } ?? NSNull(), "contextLength": self.runtime?.nCtx ?? 0, "generating": self.generating])
            #else
            call.resolve(["loadedModelId": NSNull(), "contextLength": 0, "generating": false])
            #endif
        }
    }

    @objc func load(_ call: CAPPluginCall) {
        #if canImport(llama)
        let ctx = call.getInt("contextLength") ?? 4096
        let gpu = call.getBool("gpu") ?? true
        let modelId = call.getString("modelId") ?? ""
        let path: URL
        do { path = try AppStorage.url(call.getString("path") ?? "") } catch { call.fail(error); return }
        queue.async {
            guard FileManager.default.fileExists(atPath: path.path) else { call.fail(ZinoError(.notFound, "Model file is missing.")); return }
            if !Self.backendReady { llama_backend_init(); Self.backendReady = true }
            self.runtime = nil
            self.loadedModelId = nil
            #if targetEnvironment(simulator)
            let layers = 0
            #else
            let layers = gpu ? 999 : 0
            #endif
            let threads = max(1, min(6, ProcessInfo.processInfo.activeProcessorCount - 2))
            let started = Date()
            do {
                let rt = try LlamaRuntime(path: path.path, nCtx: ctx, nBatch: 512, nThreads: threads, gpuLayers: layers) { p in
                    self.notifyListeners("loadProgress", data: ["progress": p])
                }
                self.runtime = rt
                self.loadedModelId = modelId
                call.resolve([
                    "contextLength": rt.nCtx, "trainedContextLength": Int(llama_model_n_ctx_train(rt.model)),
                    "gpuOffload": layers > 0 && llama_supports_gpu_offload(), "loadMs": Int(Date().timeIntervalSince(started) * 1000)
                ])
            } catch { call.fail(error) }
        }
        #else
        call.fail(ZinoError(.modelLoadFailed, "This build does not include llama.cpp. Build llama.xcframework (scripts/build-llama-xcframework.sh) and rebuild."))
        #endif
    }

    @objc func unload(_ call: CAPPluginCall) {
        queue.async {
            #if canImport(llama)
            self.runtime = nil
            #endif
            self.loadedModelId = nil
            call.resolve()
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        cancelLock.lock()
        cancelled.insert(call.getString("requestId") ?? "")
        cancelLock.unlock()
        call.resolve()
    }

    @objc func countTokens(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        queue.async {
            #if canImport(llama)
            if let rt = self.runtime { call.resolve(["count": rt.tokenize(text, addSpecial: false).count]); return }
            #endif
            call.resolve(["count": NSNull()])
        }
    }

    @objc func generate(_ call: CAPPluginCall) {
        #if canImport(llama)
        let requestId = call.getString("requestId") ?? UUID().uuidString
        let msgs = (call.getArray("messages") as? [[String: Any]] ?? []).map { (($0["role"] as? String) ?? "user", ($0["content"] as? String) ?? "") }
        let cfg = call.getObject("config") ?? [:]
        let config = GenConfig(
            maxTokens: cfg["maxTokens"] as? Int ?? 512, temperature: (cfg["temperature"] as? NSNumber)?.floatValue ?? 0.7,
            topP: (cfg["topP"] as? NSNumber)?.floatValue ?? 0.95, topK: cfg["topK"] as? Int ?? 40,
            repeatPenalty: (cfg["repeatPenalty"] as? NSNumber)?.floatValue ?? 1.1, grammar: cfg["grammar"] as? String,
            stop: cfg["stop"] as? [String] ?? []
        )
        queue.async {
            defer {
                self.cancelLock.lock(); self.cancelled.remove(requestId); self.cancelLock.unlock()
                self.generating = false
            }
            guard let rt = self.runtime else { call.fail(ZinoError(.modelNotLoaded, "No on-device model is loaded.")); return }
            self.generating = true
            let normalized = LlamaRuntime.normalize(msgs)
            var prompt = rt.applyTemplate(normalized)
            var stops = ["<|im_end|>", "<|eot_id|>", "<end_of_turn>", "<|end|>", "<|endoftext|>"]
            if prompt == nil || prompt!.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let f = ChatTemplateFallback.format(normalized, arch: rt.meta("general.architecture") ?? "")
                prompt = f.prompt
                stops = f.stops
            }
            stops.append(contentsOf: config.stop)
            do {
                var text = ""
                let r = try rt.generate(prompt: prompt!, config: config, stops: stops, isCancelled: { self.isCancelled(requestId) }) { piece in
                    text += piece
                    self.notifyListeners("token", data: ["requestId": requestId, "text": piece])
                }
                call.resolve(["text": text, "promptTokens": r.prompt, "completionTokens": r.completion, "tokensPerSecond": r.tps, "stopReason": r.stop])
            } catch { call.fail(error) }
        }
        #else
        call.fail(ZinoError(.modelNotLoaded, "This build does not include llama.cpp."))
        #endif
    }

    @objc func benchmark(_ call: CAPPluginCall) {
        #if canImport(llama)
        let pp = call.getInt("promptTokens") ?? 256
        let tg = call.getInt("genTokens") ?? 64
        queue.async {
            guard let rt = self.runtime else { call.fail(ZinoError(.modelNotLoaded, "Load a model first.")); return }
            do {
                let b = try rt.benchmark(promptTokens: pp, genTokens: tg)
                call.resolve(["promptTokens": b.pp, "promptTps": b.ppTps, "genTokens": b.tg, "genTps": b.tgTps])
            } catch { call.fail(error) }
        }
        #else
        call.fail(ZinoError(.modelNotLoaded, "This build does not include llama.cpp."))
        #endif
    }
}

struct GenConfig {
    var maxTokens: Int
    var temperature: Float
    var topP: Float
    var topK: Int
    var repeatPenalty: Float
    var grammar: String?
    var stop: [String]
}

enum ChatTemplateFallback {
    static func format(_ m: [(String, String)], arch: String) -> (prompt: String, stops: [String]) {
        let a = arch.lowercased()
        if a.contains("gemma") {
            var out = ""
            var sys = ""
            for (r, c) in m {
                if r == "system" { sys += c + "\n\n"; continue }
                let role = r == "assistant" ? "model" : "user"
                out += "<start_of_turn>\(role)\n\(role == "user" ? sys + c : c)<end_of_turn>\n"
                if role == "user" { sys = "" }
            }
            return (out + "<start_of_turn>model\n", ["<end_of_turn>"])
        }
        if a.contains("phi") {
            return (m.map { "<|\($0.0)|>\n\($0.1)<|end|>\n" }.joined() + "<|assistant|>\n", ["<|end|>", "<|endoftext|>"])
        }
        if a == "llama" || a == "llama4" {
            return (m.map { "<|start_header_id|>\($0.0)<|end_header_id|>\n\n\($0.1)<|eot_id|>" }.joined() + "<|start_header_id|>assistant<|end_header_id|>\n\n", ["<|eot_id|>", "<|end_of_text|>"])
        }
        return (m.map { "<|im_start|>\($0.0)\n\($0.1)<|im_end|>\n" }.joined() + "<|im_start|>assistant\n", ["<|im_end|>", "<|endoftext|>"])
    }
}

#if canImport(llama)
private final class ProgressBox {
    let f: (Float) -> Void
    var last: Float = -1
    init(_ f: @escaping (Float) -> Void) { self.f = f }
}

final class LlamaRuntime {
    let model: OpaquePointer
    let ctx: OpaquePointer
    let vocab: OpaquePointer
    let nCtx: Int
    let nBatch: Int
    private var cached: [llama_token] = []

    init(path: String, nCtx: Int, nBatch: Int, nThreads: Int, gpuLayers: Int, onProgress: @escaping (Float) -> Void) throws {
        var mp = llama_model_default_params()
        mp.n_gpu_layers = Int32(gpuLayers)
        let box = ProgressBox(onProgress)
        let ptr = Unmanaged.passRetained(box).toOpaque()
        defer { Unmanaged<ProgressBox>.fromOpaque(ptr).release() }
        mp.progress_callback = { p, ud in
            guard let ud else { return true }
            let b = Unmanaged<ProgressBox>.fromOpaque(ud).takeUnretainedValue()
            if p - b.last >= 0.05 || p >= 1 { b.last = p; b.f(p) }
            return true
        }
        mp.progress_callback_user_data = ptr
        guard let m = llama_model_load_from_file(path, mp) else {
            throw ZinoError(.modelLoadFailed, "llama.cpp could not load this model (unsupported architecture/quantization, corrupt file, or not enough memory).")
        }
        var cp = llama_context_default_params()
        let trained = Int(llama_model_n_ctx_train(m))
        let eff = trained > 0 ? min(nCtx, trained) : nCtx
        cp.n_ctx = UInt32(max(512, eff))
        cp.n_batch = UInt32(nBatch)
        cp.n_ubatch = UInt32(min(nBatch, 512))
        cp.n_threads = Int32(nThreads)
        cp.n_threads_batch = Int32(nThreads)
        cp.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_AUTO
        var c = llama_init_from_model(m, cp)
        if c == nil {
            cp.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_DISABLED
            c = llama_init_from_model(m, cp)
        }
        guard let ctx = c else {
            llama_model_free(m)
            throw ZinoError(.insufficientMemory, "Could not allocate a \(eff)-token context. Lower the context length or use a smaller model.")
        }
        model = m
        self.ctx = ctx
        vocab = llama_model_get_vocab(m)!
        self.nCtx = Int(llama_n_ctx(ctx))
        self.nBatch = nBatch
    }

    deinit {
        llama_free(ctx)
        llama_model_free(model)
    }

    func meta(_ key: String) -> String? {
        var buf = [CChar](repeating: 0, count: 512)
        return llama_model_meta_val_str(model, key, &buf, buf.count) >= 0 ? String(cString: buf) : nil
    }

    /// Merges system turns, maps tool results to user turns and joins consecutive same-role turns so strict templates accept them.
    static func normalize(_ msgs: [(String, String)]) -> [(String, String)] {
        var sys: [String] = []
        var turns: [(String, String)] = []
        for (r, c) in msgs {
            let t = c.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { continue }
            if r == "system" { sys.append(t); continue }
            let role = r == "assistant" ? "assistant" : "user"
            let content = r == "tool" ? "[Tool Result]\n\(t)" : t
            if let last = turns.last, last.0 == role { turns[turns.count - 1] = (role, last.1 + "\n\n" + content) } else { turns.append((role, content)) }
        }
        return (sys.isEmpty ? [] : [("system", sys.joined(separator: "\n\n"))]) + turns
    }

    func tokenize(_ text: String, addSpecial: Bool) -> [llama_token] {
        let n8 = text.utf8.count
        var toks = [llama_token](repeating: 0, count: n8 + 8)
        var n = llama_tokenize(vocab, text, Int32(n8), &toks, Int32(toks.count), addSpecial, true)
        if n < 0 {
            toks = [llama_token](repeating: 0, count: Int(-n))
            n = llama_tokenize(vocab, text, Int32(n8), &toks, Int32(toks.count), addSpecial, true)
        }
        return n > 0 ? Array(toks.prefix(Int(n))) : []
    }

    func applyTemplate(_ msgs: [(String, String)]) -> String? {
        guard let tmpl = llama_model_chat_template(model, nil) else { return nil }
        let roles = msgs.map { strdup($0.0) }
        let contents = msgs.map { strdup($0.1) }
        defer { roles.forEach { free($0) }; contents.forEach { free($0) } }
        var chat = (0..<msgs.count).map { llama_chat_message(role: UnsafePointer(roles[$0]), content: UnsafePointer(contents[$0])) }
        var buf = [CChar](repeating: 0, count: msgs.reduce(0) { $0 + $1.1.utf8.count } * 2 + 4096)
        var n = llama_chat_apply_template(tmpl, &chat, chat.count, true, &buf, Int32(buf.count))
        if n < 0 { return nil }
        if Int(n) > buf.count {
            buf = [CChar](repeating: 0, count: Int(n) + 1)
            n = llama_chat_apply_template(tmpl, &chat, chat.count, true, &buf, Int32(buf.count))
            if n < 0 { return nil }
        }
        return String(decoding: buf.prefix(Int(n)).map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }

    private func piece(_ t: llama_token) -> [UInt8] {
        var buf = [CChar](repeating: 0, count: 64)
        var n = llama_token_to_piece(vocab, t, &buf, Int32(buf.count), 0, false)
        if n < 0 {
            buf = [CChar](repeating: 0, count: Int(-n))
            n = llama_token_to_piece(vocab, t, &buf, Int32(buf.count), 0, false)
        }
        return n > 0 ? buf.prefix(Int(n)).map { UInt8(bitPattern: $0) } : []
    }

    private func decode(_ toks: inout [llama_token], from start: Int) throws {
        var i = start
        while i < toks.count {
            let n = min(nBatch, toks.count - i)
            let rc = toks.withUnsafeMutableBufferPointer { llama_decode(ctx, llama_batch_get_one($0.baseAddress! + i, Int32(n))) }
            if rc != 0 {
                cached = []
                llama_memory_clear(llama_get_memory(ctx), true)
                throw ZinoError(rc == 1 ? .insufficientMemory : .unknown, "llama_decode failed (\(rc)).")
            }
            i += n
        }
    }

    private func prepare(_ toks: inout [llama_token]) throws {
        var common = 0
        while common < min(cached.count, toks.count) - 1 && cached[common] == toks[common] { common += 1 }
        let mem = llama_get_memory(ctx)
        if common == 0 || !llama_memory_seq_rm(mem, 0, Int32(common), -1) {
            llama_memory_clear(mem, true)
            common = 0
        }
        do { try decode(&toks, from: common) } catch {
            if common > 0 {
                llama_memory_clear(mem, true)
                cached = []
                try decode(&toks, from: 0)
            } else { throw error }
        }
        cached = toks
    }

    private func sampler(_ c: GenConfig) -> UnsafeMutablePointer<llama_sampler> {
        let chain = llama_sampler_chain_init(llama_sampler_chain_default_params())!
        if let g = c.grammar, !g.isEmpty, let gs = llama_sampler_init_grammar(vocab, g, "root") { llama_sampler_chain_add(chain, gs) }
        llama_sampler_chain_add(chain, llama_sampler_init_penalties(llama_vocab_n_tokens(vocab), 64, c.repeatPenalty, 0, 0))
        if c.temperature <= 0.01 {
            llama_sampler_chain_add(chain, llama_sampler_init_greedy())
        } else {
            llama_sampler_chain_add(chain, llama_sampler_init_top_k(Int32(c.topK)))
            llama_sampler_chain_add(chain, llama_sampler_init_top_p(c.topP, 1))
            llama_sampler_chain_add(chain, llama_sampler_init_min_p(0.05, 1))
            llama_sampler_chain_add(chain, llama_sampler_init_temp(c.temperature))
            llama_sampler_chain_add(chain, llama_sampler_init_dist(UInt32.random(in: 0..<UInt32.max)))
        }
        return chain
    }

    func generate(prompt: String, config: GenConfig, stops: [String], isCancelled: () -> Bool, onText: (String) -> Void) throws -> (prompt: Int, completion: Int, tps: Double, stop: String) {
        var toks = tokenize(prompt, addSpecial: true)
        guard !toks.isEmpty else { throw ZinoError(.invalidArgument, "Empty prompt.") }
        let maxPrompt = max(256, nCtx - 128)
        if toks.count > maxPrompt {
            let head = min(220, maxPrompt / 4)
            toks = Array(toks.prefix(head)) + Array(toks.suffix(maxPrompt - head))
            cached = []
            llama_memory_clear(llama_get_memory(ctx), true)
        }
        try prepare(&toks)
        let promptCount = toks.count
        let s = sampler(config)
        defer { llama_sampler_free(s) }
        var utf8 = UTF8StreamAccumulator()
        var held = ""
        var produced = 0
        var stop = "max_tokens"
        let maxStop = stops.map(\.count).max() ?? 0
        let t0 = Date()
        func flush(keep: Int) {
            guard held.count > keep else { return }
            let cut = held.index(held.endIndex, offsetBy: -keep)
            let out = String(held[..<cut])
            if !out.isEmpty { onText(out) }
            held = String(held[cut...])
        }
        while produced < config.maxTokens {
            if isCancelled() { stop = "cancelled"; break }
            if toks.count + 1 >= nCtx { stop = "context_full"; break }
            let t = llama_sampler_sample(s, ctx, -1)
            if llama_vocab_is_eog(vocab, t) { stop = "eos"; break }
            produced += 1
            held += utf8.append(piece(t))
            toks.append(t)
            if maxStop > 0, let hit = stops.compactMap({ held.range(of: $0) }).min(by: { $0.lowerBound < $1.lowerBound }) {
                held = String(held[..<hit.lowerBound])
                flush(keep: 0)
                stop = "stop"
                break
            }
            flush(keep: maxStop)
            var next = [t]
            let rc = next.withUnsafeMutableBufferPointer { llama_decode(ctx, llama_batch_get_one($0.baseAddress!, 1)) }
            if rc != 0 { stop = rc == 1 ? "context_full" : "error"; break }
            cached.append(t)
        }
        if stop != "stop" {
            held += utf8.flush()
            flush(keep: 0)
        }
        if ["error", "context_full", "cancelled"].contains(stop) {
            cached = []
            llama_memory_clear(llama_get_memory(ctx), true)
        }
        let el = Date().timeIntervalSince(t0)
        return (promptCount, produced, el > 0 ? Double(produced) / el : 0, stop)
    }

    func benchmark(promptTokens: Int, genTokens: Int) throws -> (pp: Int, ppTps: Double, tg: Int, tgTps: Double) {
        let n = min(promptTokens, nCtx - genTokens - 8)
        guard n > 8 else { throw ZinoError(.invalidArgument, "Context too small for a benchmark.") }
        let vs = Int(llama_vocab_n_tokens(vocab))
        var toks: [llama_token] = (0..<n).map { llama_token(1000 + ($0 * 7919) % max(1, vs - 1000)) }
        llama_memory_clear(llama_get_memory(ctx), true)
        cached = []
        let t0 = Date()
        try decode(&toks, from: 0)
        let ppEl = Date().timeIntervalSince(t0)
        let s = sampler(GenConfig(maxTokens: genTokens, temperature: 0, topP: 1, topK: 1, repeatPenalty: 1, grammar: nil, stop: []))
        defer { llama_sampler_free(s) }
        let t1 = Date()
        var produced = 0
        for _ in 0..<genTokens {
            var next = [llama_sampler_sample(s, ctx, -1)]
            if next.withUnsafeMutableBufferPointer({ llama_decode(ctx, llama_batch_get_one($0.baseAddress!, 1)) }) != 0 { break }
            produced += 1
        }
        let tgEl = Date().timeIntervalSince(t1)
        llama_memory_clear(llama_get_memory(ctx), true)
        cached = []
        return (n, ppEl > 0 ? Double(n) / ppEl : 0, produced, tgEl > 0 ? Double(produced) / tgEl : 0)
    }
}
#endif
