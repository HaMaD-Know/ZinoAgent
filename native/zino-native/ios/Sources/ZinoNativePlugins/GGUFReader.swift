import Foundation

/// Streaming GGUF v2/v3 header reader. Reads key/value metadata without loading the model and
/// skips large arrays (vocabularies) by seeking, so templates stored after the vocab are found.
struct GGUFReader {
    struct Info {
        var version: UInt32 = 0
        var architecture = ""
        var name: String?
        /// The model's own settings as JSON (TRELLIS.2 files).
        var config: String?
        var sizeLabel: String?
        var fileType: Int?
        var contextLength: Int?
        var blockCount: Int?
        var embeddingLength: Int?
        var headCount: Int?
        var headCountKv: Int?
        var hasChatTemplate = false
        var sizeBytes: Int64 = 0
        /// Tensor name -> shape in PyTorch order (largest-stride dimension first).
        var tensors: [String: [Int]] = [:]
        /// ggml type id that holds most of the weights.
        var mainType: Int?
    }

    private let handle: FileHandle
    private var buffer = Data()
    private var bufferStart: UInt64 = 0
    private var offset: UInt64 = 0

    init(url: URL) throws {
        handle = try FileHandle(forReadingFrom: url)
    }

    private mutating func bytes(_ n: Int) throws -> Data {
        if offset < bufferStart || offset + UInt64(n) > bufferStart + UInt64(buffer.count) {
            try handle.seek(toOffset: offset)
            buffer = try handle.read(upToCount: max(n, 1 << 20)) ?? Data()
            bufferStart = offset
            guard buffer.count >= n else { throw ZinoError(.unsupportedFormat, "Unexpected end of GGUF header.") }
        }
        let start = Int(offset - bufferStart)
        offset += UInt64(n)
        return buffer.subdata(in: start..<(start + n))
    }

    private mutating func int<T: FixedWidthInteger>(_: T.Type) throws -> T {
        let d = try bytes(MemoryLayout<T>.size)
        return d.withUnsafeBytes { $0.loadUnaligned(as: T.self) }.littleEndian
    }

    private mutating func string() throws -> String {
        let n = try int(UInt64.self)
        guard n < 64 << 20 else { throw ZinoError(.unsupportedFormat, "Corrupt GGUF string length.") }
        if n > 2 << 20 {
            offset += n
            return ""
        }
        return String(decoding: try bytes(Int(n)), as: UTF8.self)
    }

    private static func scalarSize(_ t: UInt32) -> Int? {
        switch t {
        case 0, 1, 7: return 1
        case 2, 3: return 2
        case 4, 5, 6: return 4
        case 10, 11, 12: return 8
        default: return nil
        }
    }

    private mutating func value(_ type: UInt32) throws -> Any? {
        switch type {
        case 0: return Int(try int(UInt8.self))
        case 1: return Int(try int(Int8.self))
        case 2: return Int(try int(UInt16.self))
        case 3: return Int(try int(Int16.self))
        case 4: return Int(try int(UInt32.self))
        case 5: return Int(try int(Int32.self))
        case 6: _ = try int(UInt32.self); return nil
        case 7: return Int(try int(UInt8.self))
        case 8: return try string()
        case 9:
            let et = try int(UInt32.self)
            let count = try int(UInt64.self)
            if let sz = GGUFReader.scalarSize(et) {
                offset += count * UInt64(sz)
            } else if et == 8 {
                for _ in 0..<count {
                    let n = try int(UInt64.self)
                    offset += n
                }
            } else {
                throw ZinoError(.unsupportedFormat, "Unsupported nested GGUF array.")
            }
            return nil
        case 10: return Int(truncatingIfNeeded: try int(UInt64.self))
        case 11: return Int(truncatingIfNeeded: try int(Int64.self))
        case 12: _ = try int(UInt64.self); return nil
        default: throw ZinoError(.unsupportedFormat, "Unknown GGUF value type \(type).")
        }
    }

    /// `withTensors` also reads the tensor list, used to recognise image, video and 3D models.
    static func read(_ url: URL, withTensors: Bool = false) throws -> Info {
        var r = try GGUFReader(url: url)
        defer { try? r.handle.close() }
        var info = Info()
        info.sizeBytes = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int64) ?? 0
        guard try r.int(UInt32.self) == 0x4655_4747 else { throw ZinoError(.unsupportedFormat, "Not a GGUF file (bad magic).") }
        info.version = try r.int(UInt32.self)
        guard info.version == 2 || info.version == 3 else { throw ZinoError(.unsupportedFormat, "Unsupported GGUF version \(info.version).") }
        let tensorCount = try r.int(UInt64.self)
        let kv = try r.int(UInt64.self)
        guard kv < 100_000 else { throw ZinoError(.unsupportedFormat, "Corrupt GGUF header.") }
        var strings: [String: String] = [:]
        var ints: [String: Int] = [:]
        for _ in 0..<kv {
            let key = try r.string()
            let t = try r.int(UInt32.self)
            if key == "tokenizer.chat_template" { info.hasChatTemplate = true }
            let v = try r.value(t)
            if let s = v as? String { strings[key] = s } else if let i = v as? Int { ints[key] = i }
        }
        let arch = (strings["general.architecture"] ?? "").lowercased()
        info.architecture = arch
        info.name = strings["general.name"] ?? strings["general.basename"]
        info.config = strings["trellis.config_json"]
        info.sizeLabel = strings["general.size_label"]
        info.fileType = ints["general.file_type"]
        info.contextLength = ints["\(arch).context_length"]
        info.blockCount = ints["\(arch).block_count"]
        info.embeddingLength = ints["\(arch).embedding_length"]
        info.headCount = ints["\(arch).attention.head_count"]
        info.headCountKv = ints["\(arch).attention.head_count_kv"] ?? info.headCount
        if withTensors { try r.readTensors(tensorCount, into: &info) }
        return info
    }

    private mutating func readTensors(_ count: UInt64, into info: inout Info) throws {
        guard count < 100_000 else { throw ZinoError(.unsupportedFormat, "Corrupt GGUF tensor list.") }
        var weights: [Int: Double] = [:]
        var lastOffset: UInt64 = 0
        for _ in 0..<count {
            let name = try string()
            let dims = try int(UInt32.self)
            guard dims <= 8 else { throw ZinoError(.unsupportedFormat, "Corrupt GGUF tensor list.") }
            var shape: [Int] = []
            for _ in 0..<dims { shape.append(Int(clamping: try int(UInt64.self))) }
            let type = Int(try int(UInt32.self))
            lastOffset = max(lastOffset, try int(UInt64.self))
            info.tensors[name] = shape.reversed()
            weights[type, default: 0] += shape.reduce(1.0) { $0 * Double($1) }
        }
        info.mainType = weights.max { $0.value < $1.value }?.key
        guard lastOffset < UInt64(max(0, info.sizeBytes)) else {
            throw ZinoError(.downloadCorrupt, "The file is incomplete. Download or import it again.")
        }
    }
}

/// Reads the header of a .safetensors file (names and shapes only).
enum SafetensorsReader {
    static func read(_ url: URL) throws -> [String: [Int]] {
        let h = try FileHandle(forReadingFrom: url)
        defer { try? h.close() }
        guard let head = try h.read(upToCount: 8), head.count == 8 else { throw ZinoError(.unsupportedFormat, "Not a safetensors file.") }
        let n = head.withUnsafeBytes { $0.loadUnaligned(as: UInt64.self) }.littleEndian
        guard n > 1, n < 100 << 20, let json = try h.read(upToCount: Int(n)), json.count == Int(n),
              let obj = try? JSONSerialization.jsonObject(with: json) as? [String: Any] else {
            throw ZinoError(.unsupportedFormat, "Not a readable safetensors file.")
        }
        var out: [String: [Int]] = [:]
        var end = 0
        for (name, v) in obj where name != "__metadata__" {
            guard let t = v as? [String: Any], let shape = t["shape"] as? [Int] else { continue }
            out[name] = shape
            if let o = t["data_offsets"] as? [Int], o.count == 2 { end = max(end, o[1]) }
        }
        guard AppStorage.size(of: url) >= Int64(8 + Int(n) + end) else {
            throw ZinoError(.downloadCorrupt, "The file is incomplete. Download or import it again.")
        }
        return out
    }
}
