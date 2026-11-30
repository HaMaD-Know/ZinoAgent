import Foundation
import Capacitor
import ZIPFoundation

/// Model downloads with pause/resume (resume data), retry, size + SHA-256 verification and
/// optional zip extraction. Files are treated as data and never executed.
@objc(ZinoDownloadPlugin)
public class ZinoDownloadPlugin: CAPPlugin, CAPBridgedPlugin, URLSessionDownloadDelegate {
    public let identifier = "ZinoDownloadPlugin"
    public let jsName = "ZinoDownload"
    public let pluginMethods: [CAPPluginMethod] = ["start", "pause", "resume", "cancel"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private final class Job {
        let id: String
        let url: URL
        let dest: String
        let sha256: String?
        let expected: Int64?
        let unzipTo: String?
        let headers: [String: String]
        var task: URLSessionDownloadTask?
        var resumeData: Data?
        var lastEmit = Date.distantPast
        var lastBytes: Int64 = 0
        var lastTime = Date()
        init(id: String, url: URL, dest: String, sha256: String?, expected: Int64?, unzipTo: String?, headers: [String: String]) {
            self.id = id; self.url = url; self.dest = dest; self.sha256 = sha256; self.expected = expected; self.unzipTo = unzipTo; self.headers = headers
        }
    }

    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 120
        cfg.timeoutIntervalForResource = 24 * 3600
        cfg.waitsForConnectivity = true
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()
    private var jobs: [String: Job] = [:]
    private var byTask: [Int: String] = [:]
    private let lock = NSLock()

    private func emitState(_ id: String, _ state: String, error: String? = nil, path: String? = nil) {
        var d: [String: Any] = ["id": id, "state": state]
        if let error { d["error"] = error }
        if let path { d["path"] = path }
        notifyListeners("state", data: d)
    }

    private func resumeFile(_ id: String) -> URL? { try? AppStorage.url("downloads/\(id).resume") }

    private func begin(_ job: Job) {
        let task: URLSessionDownloadTask
        if let rd = job.resumeData ?? resumeFile(job.id).flatMap({ try? Data(contentsOf: $0) }) {
            task = session.downloadTask(withResumeData: rd)
        } else {
            var req = URLRequest(url: job.url)
            for (k, v) in job.headers { req.setValue(v, forHTTPHeaderField: k) }
            task = session.downloadTask(with: req)
        }
        job.resumeData = nil
        job.task = task
        lock.lock(); byTask[task.taskIdentifier] = job.id; lock.unlock()
        task.resume()
        emitState(job.id, "downloading")
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let s = call.getString("url"), let url = URL(string: s), url.scheme == "https",
              let dest = call.getString("destPath") else {
            call.fail(ZinoError(.invalidArgument, "A valid https URL, id and destPath are required.")); return
        }
        let expected = call.getDouble("expectedBytes").map { Int64($0) }
        if let e = expected, AppStorage.freeSpace().free > 0, Double(e) * 1.05 > Double(AppStorage.freeSpace().free) {
            call.fail(ZinoError(.insufficientStorage, "Not enough free storage for this download.")); return
        }
        let job = Job(id: id, url: url, dest: dest, sha256: call.getString("sha256")?.lowercased(), expected: expected, unzipTo: call.getString("unzipTo"),
                      headers: (call.getObject("headers") as? [String: String]) ?? [:])
        lock.lock(); jobs[id] = job; lock.unlock()
        begin(job)
        call.resolve()
    }

    @objc func pause(_ call: CAPPluginCall) {
        lock.lock(); let job = jobs[call.getString("id") ?? ""]; lock.unlock()
        guard let job, let task = job.task else { call.resolve(); return }
        task.cancel(byProducingResumeData: { data in
            job.resumeData = data
            if let data, let f = self.resumeFile(job.id) { try? AppStorage.ensureParent(f); try? data.write(to: f) }
            self.emitState(job.id, "paused")
            call.resolve()
        })
    }

    @objc func resume(_ call: CAPPluginCall) {
        lock.lock(); let job = jobs[call.getString("id") ?? ""]; lock.unlock()
        guard let job else { call.fail(ZinoError(.notFound, "Download not found — retry it.")); return }
        begin(job)
        call.resolve()
    }

    @objc func cancel(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        lock.lock(); let job = jobs.removeValue(forKey: id); lock.unlock()
        job?.task?.cancel()
        if let f = resumeFile(id) { try? FileManager.default.removeItem(at: f) }
        emitState(id, "cancelled")
        call.resolve()
    }

    private func job(for task: URLSessionTask) -> Job? {
        lock.lock(); defer { lock.unlock() }
        guard let id = byTask[task.taskIdentifier] else { return nil }
        return jobs[id]
    }

    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let job = job(for: downloadTask) else { return }
        let now = Date()
        guard now.timeIntervalSince(job.lastEmit) > 0.4 else { return }
        let bps = Double(totalBytesWritten - job.lastBytes) / max(0.001, now.timeIntervalSince(job.lastTime))
        job.lastEmit = now
        job.lastBytes = totalBytesWritten
        job.lastTime = now
        notifyListeners("progress", data: ["id": job.id, "received": totalBytesWritten, "total": totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : (job.expected ?? 0), "bytesPerSecond": bps])
    }

    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let job = job(for: downloadTask) else { return }
        let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        guard status >= 200 && status < 300 else { emitState(job.id, "failed", error: "Server returned HTTP \(status)."); return }
        do {
            let dest = try AppStorage.url(job.dest)
            try AppStorage.ensureParent(dest)
            if FileManager.default.fileExists(atPath: dest.path) { try FileManager.default.removeItem(at: dest) }
            try FileManager.default.moveItem(at: location, to: dest)
            if let f = resumeFile(job.id) { try? FileManager.default.removeItem(at: f) }
            DispatchQueue.global(qos: .utility).async { self.finish(job, dest) }
        } catch {
            emitState(job.id, "failed", error: error.localizedDescription)
        }
    }

    private func finish(_ job: Job, _ dest: URL) {
        let size = AppStorage.size(of: dest)
        if let e = job.expected, e > 0, size != e {
            try? FileManager.default.removeItem(at: dest)
            emitState(job.id, "failed", error: "Size mismatch: expected \(e) bytes, got \(size). The file was deleted.")
            return
        }
        if let want = job.sha256, !want.isEmpty {
            emitState(job.id, "verifying")
            let got = (try? ZinoFilesPlugin.hashFile(dest)) ?? ""
            if got != want {
                try? FileManager.default.removeItem(at: dest)
                emitState(job.id, "failed", error: "Checksum mismatch (SHA-256). The corrupt file was deleted; retry the download.")
                return
            }
        }
        var finalPath = job.dest
        if let unzip = job.unzipTo {
            emitState(job.id, "extracting")
            do {
                let out = try AppStorage.url(unzip)
                if FileManager.default.fileExists(atPath: out.path) { try FileManager.default.removeItem(at: out) }
                try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                try FileManager.default.unzipItem(at: dest, to: out)
                try? FileManager.default.removeItem(at: dest)
                finalPath = unzip
            } catch {
                emitState(job.id, "failed", error: "Extraction failed: \(error.localizedDescription)")
                return
            }
        }
        lock.lock(); jobs.removeValue(forKey: job.id); lock.unlock()
        emitState(job.id, "completed", path: finalPath)
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error, let job = job(for: task) else { return }
        let ns = error as NSError
        if ns.code == NSURLErrorCancelled { return } // pause/cancel already reported
        if let rd = ns.userInfo[NSURLSessionDownloadTaskResumeData] as? Data {
            job.resumeData = rd
            if let f = resumeFile(job.id) { try? AppStorage.ensureParent(f); try? rd.write(to: f) }
            emitState(job.id, "paused", error: "Connection lost — tap Resume. (\(error.localizedDescription))")
        } else {
            emitState(job.id, "failed", error: error.localizedDescription)
        }
    }
}
