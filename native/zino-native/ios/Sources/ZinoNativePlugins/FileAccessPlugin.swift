import Foundation
import Capacitor
import UIKit
import UniformTypeIdentifiers
import PDFKit
import CryptoKit
import ZIPFoundation

/// User-authorised folders (security-scoped bookmarks) and app-private storage.
/// Every path is validated against the folder root; nothing is ever overwritten implicitly and
/// deletions go to `.zino_trash`. No shell, no arbitrary execution.
@objc(ZinoFilesPlugin)
public class ZinoFilesPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "ZinoFilesPlugin"
    public let jsName = "ZinoFiles"
    public let pluginMethods: [CAPPluginMethod] = [
        "pickFolder", "listFolders", "removeFolder", "list", "stat", "readText", "readBase64", "writeText", "writeBase64", "mkdir", "move",
        "copy", "trash", "deleteGitInternal", "sha256", "resolveUrl", "importFiles", "exportFile", "appInfo", "appDirSize", "appDelete",
        "appWriteBase64", "appReadBase64", "appWriteText", "appReadText", "appStat", "appCopy", "appFileUrl", "importFromFolder", "exportToFolder"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private struct StoredFolder: Codable {
        var id: String
        var name: String
        var bookmark: Data
        var lastPath: String
    }

    private let fm = FileManager.default
    private var active: [String: URL] = [:]
    private let lock = NSLock()
    private var pickerCall: CAPPluginCall?
    private var pickerMode: String = ""
    private var pickerDest: String = ""

    // MARK: folder registry

    private var registryURL: URL { (try? AppStorage.url("folders.json")) ?? AppStorage.root.appendingPathComponent("folders.json") }

    private func loadRegistry() -> [StoredFolder] {
        guard let d = try? Data(contentsOf: registryURL) else { return [] }
        return (try? JSONDecoder().decode([StoredFolder].self, from: d)) ?? []
    }

    private func saveRegistry(_ f: [StoredFolder]) {
        if let d = try? JSONEncoder().encode(f) { try? d.write(to: registryURL, options: .atomic) }
    }

    /// Resolves (and keeps open) the security scope of a folder; refreshes stale bookmarks.
    private func root(_ folderId: String) throws -> URL {
        lock.lock()
        defer { lock.unlock() }
        if let u = active[folderId] { return u }
        var reg = loadRegistry()
        guard let idx = reg.firstIndex(where: { $0.id == folderId }) else { throw ZinoError(.permissionDenied, "This folder is not authorised.") }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: reg[idx].bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else {
            throw ZinoError(.permissionDenied, "Access to “\(reg[idx].name)” was lost. Choose the folder again in Files.")
        }
        guard url.startAccessingSecurityScopedResource() else {
            throw ZinoError(.permissionDenied, "iPadOS denied access to “\(reg[idx].name)”. Choose the folder again.")
        }
        if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            reg[idx].bookmark = fresh
            reg[idx].lastPath = url.path
            saveRegistry(reg)
        }
        active[folderId] = url
        return url
    }

    /// Resolves a folder-relative path and refuses anything outside the authorised root.
    private func target(_ folderId: String, _ rel: String) throws -> URL {
        let base = try root(folderId).standardizedFileURL
        let parts = rel.split(separator: "/").map(String.init).filter { !$0.isEmpty && $0 != "." }
        if parts.contains("..") || rel.contains("\0") { throw ZinoError(.pathOutsideScope, "Path “\(rel)” leaves the authorised folder.") }
        var u = base
        for p in parts { u.appendPathComponent(p) }
        let resolved = u.resolvingSymlinksInPath().path
        let rootPath = base.resolvingSymlinksInPath().path
        if resolved != rootPath && !resolved.hasPrefix(rootPath + "/") && fm.fileExists(atPath: u.path) {
            throw ZinoError(.pathOutsideScope, "Path “\(rel)” resolves outside the authorised folder.")
        }
        return u
    }

    private func relPath(_ folderId: String, _ url: URL) -> String {
        guard let base = try? root(folderId).standardizedFileURL.resolvingSymlinksInPath().path else { return url.lastPathComponent }
        let p = url.standardizedFileURL.resolvingSymlinksInPath().path
        return p.hasPrefix(base) ? String(p.dropFirst(base.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/")) : url.lastPathComponent
    }

    private func entry(_ folderId: String, _ url: URL) -> [String: Any] {
        let v = try? url.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey])
        return [
            "path": relPath(folderId, url), "name": url.lastPathComponent, "isDir": v?.isDirectory ?? false,
            "size": v?.fileSize ?? 0, "modified": Int((v?.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000)
        ]
    }

    private func coordinatedWrite(_ url: URL, _ body: (URL) throws -> Void) throws {
        var err: NSError?
        var inner: Error?
        NSFileCoordinator().coordinate(writingItemAt: url, options: [], error: &err) { u in
            do { try body(u) } catch { inner = error }
        }
        if let e = err { throw e }
        if let e = inner { throw e }
    }

    private func mustExist(_ u: URL, _ rel: String) throws {
        if !fm.fileExists(atPath: u.path) { throw ZinoError(.notFound, "“\(rel)” does not exist.") }
    }
    private func mustNotExist(_ u: URL, _ rel: String) throws {
        if fm.fileExists(atPath: u.path) { throw ZinoError(.nameCollision, "“\(rel)” already exists.") }
    }

    // MARK: folders

    @objc func pickFolder(_ call: CAPPluginCall) {
        presentPicker(call, types: [.folder], mode: "folder", dest: "", multiple: false)
    }

    @objc func listFolders(_ call: CAPPluginCall) {
        let out: [[String: Any]] = loadRegistry().map { f in
            var accessible = true
            do { _ = try root(f.id) } catch { accessible = false }
            return ["id": f.id, "name": f.name, "accessible": accessible]
        }
        call.resolve(["folders": out])
    }

    @objc func removeFolder(_ call: CAPPluginCall) {
        let id = call.getString("folderId") ?? ""
        lock.lock()
        active[id]?.stopAccessingSecurityScopedResource()
        active.removeValue(forKey: id)
        lock.unlock()
        saveRegistry(loadRegistry().filter { $0.id != id })
        call.resolve()
    }

    // MARK: browse / read

    @objc func list(_ call: CAPPluginCall) {
        runAsync(call) {
            let fid = try call.requireString("folderId")
            let rel = call.getString("path") ?? ""
            let dir = try self.target(fid, rel)
            try self.mustExist(dir, rel)
            let limit = call.getInt("limit") ?? 5000
            var out: [[String: Any]] = []
            let keys: [URLResourceKey] = [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]
            if call.getBool("recursive") ?? false {
                let e = self.fm.enumerator(at: dir, includingPropertiesForKeys: keys, options: [], errorHandler: nil)
                while let u = e?.nextObject() as? URL {
                    if u.lastPathComponent == ".zino_trash" || u.lastPathComponent == ".git" { e?.skipDescendants(); continue }
                    out.append(self.entry(fid, u))
                    if out.count >= limit { break }
                }
            } else {
                for u in try self.fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys, options: []) where u.lastPathComponent != ".zino_trash" {
                    out.append(self.entry(fid, u))
                    if out.count >= limit { break }
                }
            }
            return ["entries": out]
        }
    }

    @objc func stat(_ call: CAPPluginCall) {
        runAsync(call) {
            let fid = try call.requireString("folderId")
            let u = try self.target(fid, call.getString("path") ?? "")
            return ["entry": self.fm.fileExists(atPath: u.path) ? self.entry(fid, u) as Any : NSNull() as Any]
        }
    }

    @objc func readText(_ call: CAPPluginCall) {
        runAsync(call) {
            let rel = call.getString("path") ?? ""
            let u = try self.target(try call.requireString("folderId"), rel)
            try self.mustExist(u, rel)
            let max = call.getInt("maxBytes") ?? 512_000
            if u.pathExtension.lowercased() == "pdf" {
                guard let doc = PDFDocument(url: u) else { throw ZinoError(.unsupportedFormat, "Could not open the PDF.") }
                let text = doc.string ?? ""
                return ["text": String(text.prefix(max)), "truncated": text.count > max]
            }
            let h = try FileHandle(forReadingFrom: u)
            defer { try? h.close() }
            let data = try h.read(upToCount: max + 1) ?? Data()
            return ["text": String(decoding: data.prefix(max), as: UTF8.self), "truncated": data.count > max]
        }
    }

    @objc func readBase64(_ call: CAPPluginCall) {
        runAsync(call) {
            let rel = call.getString("path") ?? ""
            let u = try self.target(try call.requireString("folderId"), rel)
            try self.mustExist(u, rel)
            var data = try Data(contentsOf: u, options: .mappedIfSafe)
            if let m = call.getInt("maxBytes") { data = data.prefix(m) }
            return ["base64": data.base64EncodedString()]
        }
    }

    // MARK: mutations (validated; never overwrite unless createOnly=false for git internals)

    private func write(_ call: CAPPluginCall, data: Data) throws {
        let rel = call.getString("path") ?? ""
        let u = try target(try call.requireString("folderId"), rel)
        let createOnly = call.getBool("createOnly") ?? true
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: u.path, isDirectory: &isDir) {
            if createOnly || isDir.boolValue { throw ZinoError(.nameCollision, "“\(rel)” already exists.") }
        }
        guard fm.fileExists(atPath: u.deletingLastPathComponent().path) else { throw ZinoError(.notFound, "The parent folder does not exist.") }
        try coordinatedWrite(u) { try data.write(to: $0, options: .atomic) }
    }

    @objc func writeText(_ call: CAPPluginCall) {
        runAsync(call) { try self.write(call, data: Data((call.getString("text") ?? "").utf8)); return nil }
    }
    @objc func writeBase64(_ call: CAPPluginCall) {
        runAsync(call) {
            guard let d = Data(base64Encoded: call.getString("base64") ?? "") else { throw ZinoError(.invalidArgument, "Invalid base64.") }
            try self.write(call, data: d)
            return nil
        }
    }

    @objc func mkdir(_ call: CAPPluginCall) {
        runAsync(call) {
            let rel = call.getString("path") ?? ""
            let u = try self.target(try call.requireString("folderId"), rel)
            try self.mustNotExist(u, rel)
            try self.coordinatedWrite(u) { try self.fm.createDirectory(at: $0, withIntermediateDirectories: false) }
            return nil
        }
    }

    @objc func move(_ call: CAPPluginCall) {
        runAsync(call) {
            let fid = try call.requireString("folderId")
            let from = call.getString("from") ?? "", to = call.getString("to") ?? ""
            let a = try self.target(fid, from), b = try self.target(fid, to)
            try self.mustExist(a, from)
            try self.mustNotExist(b, to)
            if b.path.hasPrefix(a.path + "/") { throw ZinoError(.invalidArgument, "Cannot move a folder into itself.") }
            try self.fm.createDirectory(at: b.deletingLastPathComponent(), withIntermediateDirectories: true)
            var err: NSError?
            var inner: Error?
            NSFileCoordinator().coordinate(writingItemAt: a, options: .forMoving, writingItemAt: b, options: [], error: &err) { s, d in
                do { try self.fm.moveItem(at: s, to: d) } catch { inner = error }
            }
            if let e = err ?? (inner as NSError?) { throw e }
            return nil
        }
    }

    @objc func copy(_ call: CAPPluginCall) {
        runAsync(call) {
            let fid = try call.requireString("folderId")
            let from = call.getString("from") ?? "", to = call.getString("to") ?? ""
            let a = try self.target(fid, from), b = try self.target(fid, to)
            try self.mustExist(a, from)
            try self.mustNotExist(b, to)
            try self.coordinatedWrite(b) { try self.fm.copyItem(at: a, to: $0) }
            return nil
        }
    }

    @objc func trash(_ call: CAPPluginCall) {
        runAsync(call) {
            let fid = try call.requireString("folderId")
            let rel = call.getString("path") ?? ""
            if rel.isEmpty { throw ZinoError(.invalidArgument, "Cannot trash the root folder.") }
            let a = try self.target(fid, rel)
            try self.mustExist(a, rel)
            let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
            let destRel = ".zino_trash/\(stamp)/\(rel)"
            let b = try self.target(fid, destRel)
            try self.fm.createDirectory(at: b.deletingLastPathComponent(), withIntermediateDirectories: true)
            try self.coordinatedWrite(a) { try self.fm.moveItem(at: $0, to: b) }
            return ["trashPath": destRel]
        }
    }

    @objc func deleteGitInternal(_ call: CAPPluginCall) {
        runAsync(call) {
            let rel = call.getString("path") ?? ""
            guard rel.split(separator: "/").contains(".git") else { throw ZinoError(.permissionDenied, "Only git internals can be deleted permanently.") }
            let u = try self.target(try call.requireString("folderId"), rel)
            if self.fm.fileExists(atPath: u.path) { try self.fm.removeItem(at: u) }
            return nil
        }
    }

    @objc func sha256(_ call: CAPPluginCall) {
        runAsync(call, qos: .utility) {
            let rel = call.getString("path") ?? ""
            let u = try self.target(try call.requireString("folderId"), rel)
            try self.mustExist(u, rel)
            return ["hash": try ZinoFilesPlugin.hashFile(u)]
        }
    }

    static func hashFile(_ u: URL) throws -> String {
        let h = try FileHandle(forReadingFrom: u)
        defer { try? h.close() }
        var hasher = SHA256()
        while let chunk = try h.read(upToCount: 4 * 1024 * 1024), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    @objc func resolveUrl(_ call: CAPPluginCall) {
        runAsync(call) {
            let u = try self.target(try call.requireString("folderId"), call.getString("path") ?? "")
            return ["url": u.absoluteString]
        }
    }

    /// For the in-app browser: the folder root URL used as read-access scope.
    func folderRootURL(_ folderId: String) -> URL? { try? root(folderId) }

    // MARK: import / export via system UI

    @objc func importFiles(_ call: CAPPluginCall) {
        let types = (call.getArray("types") as? [String]) ?? ["public.item"]
        var ut: [UTType] = []
        for t in types {
            switch t {
            case "public.folder": ut.append(.folder)
            case "zip": ut.append(.zip)
            case "gguf": ut.append(.data)
            default: ut.append(UTType(t) ?? UTType(filenameExtension: t) ?? .data)
            }
        }
        presentPicker(call, types: ut, mode: call.getBool("asDirectory") == true ? "importDir" : "import", dest: call.getString("destDir") ?? "imports", multiple: call.getBool("multiple") ?? false)
    }

    private func presentPicker(_ call: CAPPluginCall, types: [UTType], mode: String, dest: String, multiple: Bool) {
        DispatchQueue.main.async {
            guard let vc = self.bridge?.viewController else { call.fail(ZinoError(.unknown, "No view controller")); return }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: mode == "import")
            picker.delegate = self
            picker.allowsMultipleSelection = multiple
            self.pickerCall = call
            self.pickerMode = mode
            self.pickerDest = dest
            vc.present(picker, animated: true)
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let call = pickerCall else { return }
        pickerCall = nil
        if pickerMode == "folder" { call.resolve(["folder": NSNull()]) } else { call.resolve(["files": []]) }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pickerCall else { return }
        pickerCall = nil
        let mode = pickerMode, dest = pickerDest
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                if mode == "folder" {
                    guard let url = urls.first else { call.resolve(["folder": NSNull()]); return }
                    guard url.startAccessingSecurityScopedResource() else { throw ZinoError(.permissionDenied, "iPadOS did not grant access to that folder.") }
                    let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
                    var reg = self.loadRegistry()
                    let existing = reg.first { $0.lastPath == url.standardizedFileURL.path }
                    let id = existing?.id ?? UUID().uuidString
                    reg.removeAll { $0.id == id }
                    reg.append(StoredFolder(id: id, name: url.lastPathComponent, bookmark: bookmark, lastPath: url.standardizedFileURL.path))
                    self.saveRegistry(reg)
                    self.lock.lock()
                    self.active[id] = url
                    self.lock.unlock()
                    call.resolve(["folder": ["id": id, "name": url.lastPathComponent, "accessible": true]])
                    return
                }
                var files: [[String: Any]] = []
                for src in urls {
                    let scoped = src.startAccessingSecurityScopedResource()
                    defer { if scoped { src.stopAccessingSecurityScopedResource() } }
                    let base = src.deletingPathExtension().lastPathComponent
                    if mode == "importDir" && src.pathExtension.lowercased() == "zip" {
                        let destDir = try AppStorage.url("\(dest)/\(base)-\(Int(Date().timeIntervalSince1970))")
                        try self.fm.createDirectory(at: destDir, withIntermediateDirectories: true)
                        try self.fm.unzipItem(at: src, to: destDir)
                        files.append(["path": AppStorage.relative(destDir), "name": base, "size": AppStorage.size(of: destDir)])
                    } else {
                        var destURL = try AppStorage.url("\(dest)/\(src.lastPathComponent)")
                        try AppStorage.ensureParent(destURL)
                        if self.fm.fileExists(atPath: destURL.path) {
                            destURL = try AppStorage.url("\(dest)/\(base)-\(Int(Date().timeIntervalSince1970)).\(src.pathExtension)")
                        }
                        try self.fm.copyItem(at: src, to: destURL)
                        files.append(["path": AppStorage.relative(destURL), "name": src.lastPathComponent, "size": AppStorage.size(of: destURL)])
                    }
                }
                call.resolve(["files": files])
            } catch { call.fail(error) }
        }
    }

    @objc func exportFile(_ call: CAPPluginCall) {
        guard let rel = call.getString("path"), let u = try? AppStorage.url(rel), fm.fileExists(atPath: u.path) else {
            call.fail(ZinoError(.notFound, "File not found.")); return
        }
        DispatchQueue.main.async {
            guard let vc = self.bridge?.viewController else { call.fail(ZinoError(.unknown, "No view controller")); return }
            let av = UIActivityViewController(activityItems: [u], applicationActivities: nil)
            if let pop = av.popoverPresentationController {
                pop.sourceView = vc.view
                pop.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            av.completionWithItemsHandler = { _, _, _, _ in call.resolve() }
            vc.present(av, animated: true)
        }
    }

    // MARK: app-private storage

    @objc func appInfo(_ call: CAPPluginCall) {
        let s = AppStorage.freeSpace()
        call.resolve(["dataDir": AppStorage.root.path, "freeBytes": s.free, "totalBytes": s.total])
    }
    @objc func appDirSize(_ call: CAPPluginCall) {
        runAsync(call, qos: .utility) { ["bytes": AppStorage.size(of: try AppStorage.url(call.getString("path") ?? ""))] }
    }
    @objc func appDelete(_ call: CAPPluginCall) {
        runAsync(call) {
            let rel = call.getString("path") ?? ""
            if rel.isEmpty { throw ZinoError(.invalidArgument, "Refusing to delete the storage root.") }
            let u = try AppStorage.url(rel)
            if self.fm.fileExists(atPath: u.path) { try self.fm.removeItem(at: u) }
            return nil
        }
    }
    @objc func appWriteBase64(_ call: CAPPluginCall) {
        runAsync(call) {
            guard let d = Data(base64Encoded: call.getString("base64") ?? "") else { throw ZinoError(.invalidArgument, "Invalid base64.") }
            let u = try AppStorage.url(call.getString("path") ?? "")
            try AppStorage.ensureParent(u)
            try d.write(to: u, options: .atomic)
            return ["size": d.count]
        }
    }
    @objc func appReadBase64(_ call: CAPPluginCall) {
        runAsync(call) {
            let u = try AppStorage.url(call.getString("path") ?? "")
            guard self.fm.fileExists(atPath: u.path) else { throw ZinoError(.notFound, "App file not found.") }
            return ["base64": try Data(contentsOf: u, options: .mappedIfSafe).base64EncodedString()]
        }
    }
    @objc func appWriteText(_ call: CAPPluginCall) {
        runAsync(call) {
            let d = Data((call.getString("text") ?? "").utf8)
            let u = try AppStorage.url(call.getString("path") ?? "")
            try AppStorage.ensureParent(u)
            try d.write(to: u, options: .atomic)
            return ["size": d.count]
        }
    }
    @objc func appReadText(_ call: CAPPluginCall) {
        runAsync(call) {
            let u = try AppStorage.url(call.getString("path") ?? "")
            guard self.fm.fileExists(atPath: u.path) else { throw ZinoError(.notFound, "App file not found.") }
            return ["text": String(decoding: try Data(contentsOf: u), as: UTF8.self)]
        }
    }
    @objc func appStat(_ call: CAPPluginCall) {
        runAsync(call) {
            let u = try AppStorage.url(call.getString("path") ?? "")
            var isDir: ObjCBool = false
            let exists = self.fm.fileExists(atPath: u.path, isDirectory: &isDir)
            return ["exists": exists, "size": exists ? AppStorage.size(of: u) : 0, "isDir": isDir.boolValue]
        }
    }
    @objc func appCopy(_ call: CAPPluginCall) {
        runAsync(call) {
            let a = try AppStorage.url(call.getString("from") ?? ""), b = try AppStorage.url(call.getString("to") ?? "")
            guard self.fm.fileExists(atPath: a.path) else { throw ZinoError(.notFound, "Source not found.") }
            try AppStorage.ensureParent(b)
            if self.fm.fileExists(atPath: b.path) { try self.fm.removeItem(at: b) }
            try self.fm.copyItem(at: a, to: b)
            return nil
        }
    }
    @objc func appFileUrl(_ call: CAPPluginCall) {
        do { call.resolve(["url": try AppStorage.url(call.getString("path") ?? "").absoluteString]) } catch { call.fail(error) }
    }
    @objc func importFromFolder(_ call: CAPPluginCall) {
        runAsync(call) {
            let rel = call.getString("path") ?? ""
            let src = try self.target(try call.requireString("folderId"), rel)
            try self.mustExist(src, rel)
            let dest = try AppStorage.url(call.getString("destPath") ?? "")
            try AppStorage.ensureParent(dest)
            if self.fm.fileExists(atPath: dest.path) { try self.fm.removeItem(at: dest) }
            var err: NSError?
            var inner: Error?
            NSFileCoordinator().coordinate(readingItemAt: src, options: [], error: &err) { u in
                do { try self.fm.copyItem(at: u, to: dest) } catch { inner = error }
            }
            if let e = err ?? (inner as NSError?) { throw e }
            return ["size": AppStorage.size(of: dest)]
        }
    }
    @objc func exportToFolder(_ call: CAPPluginCall) {
        runAsync(call) {
            let fid = try call.requireString("folderId")
            let src = try AppStorage.url(call.getString("path") ?? "")
            guard self.fm.fileExists(atPath: src.path) else { throw ZinoError(.notFound, "File not found.") }
            let wanted = call.getString("destPath") ?? src.lastPathComponent
            var rel = wanted
            var dest = try self.target(fid, rel)
            var n = 2
            while self.fm.fileExists(atPath: dest.path) {
                let ext = (wanted as NSString).pathExtension
                let stem = (wanted as NSString).deletingPathExtension
                rel = "\(stem) (\(n))" + (ext.isEmpty ? "" : ".\(ext)")
                dest = try self.target(fid, rel)
                n += 1
            }
            try self.fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            try self.coordinatedWrite(dest) { try self.fm.copyItem(at: src, to: $0) }
            return ["path": rel]
        }
    }
}
