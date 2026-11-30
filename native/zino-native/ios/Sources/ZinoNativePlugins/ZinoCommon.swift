import Foundation
import Capacitor

/// Error codes match `ErrorCode` in src/lib/errors.ts so the web layer can show recovery actions.
enum ZinoCode: String {
    case invalidApiKey, rateLimited, network, providerError, unsupportedModel, unsupportedFeature
    case insufficientMemory, insufficientStorage, modelLoadFailed, modelNotLoaded, downloadCorrupt
    case cancelled, unsupportedFormat, permissionDenied, pathOutsideScope, nameCollision, notFound
    case database, invalidArgument, timeout, unknown
}

struct ZinoError: Error, LocalizedError {
    let code: ZinoCode
    let message: String
    init(_ code: ZinoCode, _ message: String) {
        self.code = code
        self.message = message
    }
    var errorDescription: String? { message }
}

extension CAPPluginCall {
    func fail(_ error: Error) {
        if let z = error as? ZinoError {
            reject(z.message, z.code.rawValue, z)
        } else {
            reject(error.localizedDescription, ZinoCode.unknown.rawValue, error)
        }
    }

    func requireString(_ key: String) throws -> String {
        guard let v = getString(key) else { throw ZinoError(.invalidArgument, "Missing \(key)") }
        return v
    }
}

/// Runs `body` off the main thread and resolves/rejects the call.
func runAsync(_ call: CAPPluginCall, qos: DispatchQoS.QoSClass = .userInitiated, _ body: @escaping () throws -> [String: Any]?) {
    DispatchQueue.global(qos: qos).async {
        do {
            if let r = try body() { call.resolve(r) } else { call.resolve() }
        } catch {
            call.fail(error)
        }
    }
}

/// App-private storage root: Library/Application Support/ZinoAgent (excluded from iCloud backup).
enum AppStorage {
    static let root: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var url = base.appendingPathComponent("ZinoAgent", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        return url
    }()

    /// Resolves an app-relative path, refusing anything that escapes the root.
    static func url(_ relative: String) throws -> URL {
        let parts = relative.split(separator: "/").map(String.init).filter { !$0.isEmpty && $0 != "." }
        if parts.contains("..") || relative.contains("\0") {
            throw ZinoError(.pathOutsideScope, "Invalid app path.")
        }
        var u = root
        for p in parts { u.appendPathComponent(p) }
        return u
    }

    static func ensureParent(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    }

    static func relative(_ url: URL) -> String {
        let r = root.standardizedFileURL.path
        let p = url.standardizedFileURL.path
        return p.hasPrefix(r) ? String(p.dropFirst(r.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/")) : p
    }

    static func size(of url: URL) -> Int64 {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else { return 0 }
        if !isDir.boolValue {
            return (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int64) ?? 0
        }
        var total: Int64 = 0
        if let e = FileManager.default.enumerator(at: url, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) {
            for case let f as URL in e {
                let v = try? f.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
                if v?.isRegularFile == true { total += Int64(v?.fileSize ?? 0) }
            }
        }
        return total
    }

    static func freeSpace() -> (free: Int64, total: Int64) {
        let v = try? root.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeTotalCapacityKey])
        return (v?.volumeAvailableCapacityForImportantUsage ?? 0, Int64(v?.volumeTotalCapacity ?? 0))
    }
}

/// Incremental UTF-8 decoder that never splits multi-byte characters across chunks.
struct UTF8StreamAccumulator {
    private var buffer: [UInt8] = []

    mutating func append(_ bytes: [UInt8]) -> String {
        buffer.append(contentsOf: bytes)
        return drain()
    }

    mutating func flush() -> String {
        defer { buffer.removeAll() }
        return String(decoding: buffer, as: UTF8.self)
    }

    private mutating func drain() -> String {
        guard !buffer.isEmpty else { return "" }
        var cut = buffer.count
        // Walk back over at most 3 continuation bytes to find an incomplete trailing sequence.
        var i = buffer.count - 1
        var steps = 0
        while i >= 0 && steps < 4 {
            let b = buffer[i]
            if b & 0xC0 == 0x80 { i -= 1; steps += 1; continue }
            let need: Int = b & 0x80 == 0 ? 1 : b & 0xE0 == 0xC0 ? 2 : b & 0xF0 == 0xE0 ? 3 : b & 0xF8 == 0xF0 ? 4 : 1
            if buffer.count - i < need { cut = i }
            break
        }
        let out = String(decoding: buffer[0..<cut], as: UTF8.self)
        buffer.removeFirst(cut)
        return out
    }
}
