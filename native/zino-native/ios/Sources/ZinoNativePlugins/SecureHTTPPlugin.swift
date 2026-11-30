import Foundation
import Capacitor

/// HTTP for provider APIs, plugins, MCP and git. Credentials are injected here from the Keychain
/// by id — the secret never enters JavaScript, logs or the database. Not subject to web CORS.
@objc(ZinoHTTPPlugin)
public class ZinoHTTPPlugin: CAPPlugin, CAPBridgedPlugin, URLSessionDataDelegate {
    public let identifier = "ZinoHTTPPlugin"
    public let jsName = "ZinoHTTP"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    private final class StreamState {
        let id: String
        var status = 0
        var isError = false
        var errorBody = Data()
        var utf8 = UTF8StreamAccumulator()
        init(id: String) { self.id = id }
    }

    private lazy var streamSession: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 900
        cfg.timeoutIntervalForResource = 3600
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()
    private let plainSession: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForResource = 3600
        return URLSession(configuration: cfg)
    }()
    private var streams: [Int: StreamState] = [:]
    private var tasksById: [String: URLSessionTask] = [:]
    private let lock = NSLock()

    // MARK: request building

    private func buildRequest(_ call: CAPPluginCall) throws -> URLRequest {
        guard var comps = URLComponents(string: call.getString("url") ?? "") , let scheme = comps.scheme, ["https", "http"].contains(scheme) else {
            throw ZinoError(.invalidArgument, "Invalid URL.")
        }
        var headers = (call.getObject("headers") as? [String: String]) ?? [:]
        if let auth = call.getObject("auth"), let keyId = auth["keyId"] as? String {
            guard let secret = ZinoKeychain.get(keyId) else {
                throw ZinoError(.invalidApiKey, "The API key is missing from the Keychain. Re-enter it in Settings.")
            }
            if let user = auth["basicUser"] as? String {
                headers["Authorization"] = "Basic " + Data("\(user):\(secret)".utf8).base64EncodedString()
            } else if let q = auth["queryParam"] as? String {
                var items = comps.queryItems ?? []
                items.append(URLQueryItem(name: q, value: secret))
                comps.queryItems = items
            } else {
                headers[(auth["header"] as? String) ?? "Authorization"] = ((auth["prefix"] as? String) ?? "") + secret
            }
        }
        guard let url = comps.url else { throw ZinoError(.invalidArgument, "Invalid URL.") }
        var req = URLRequest(url: url)
        req.httpMethod = call.getString("method") ?? "GET"
        if let t = call.getDouble("timeoutMs") { req.timeoutInterval = t / 1000 }
        if let parts = call.getArray("multipart") as? [[String: Any]] {
            let boundary = "zino-\(UUID().uuidString)"
            var body = Data()
            for p in parts {
                let name = p["name"] as? String ?? "file"
                body.append("--\(boundary)\r\n".data(using: .utf8)!)
                if let v = p["value"] as? String {
                    body.append("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(v)\r\n".data(using: .utf8)!)
                    continue
                }
                var data = Data()
                if let b64 = p["base64"] as? String, let d = Data(base64Encoded: b64) { data = d }
                else if let fp = p["filePath"] as? String { data = try Data(contentsOf: try AppStorage.url(fp)) }
                let filename = p["filename"] as? String ?? "file"
                let ctype = p["contentType"] as? String ?? "application/octet-stream"
                body.append("Content-Disposition: form-data; name=\"\(name)\"; filename=\"\(filename)\"\r\nContent-Type: \(ctype)\r\n\r\n".data(using: .utf8)!)
                body.append(data)
                body.append("\r\n".data(using: .utf8)!)
            }
            body.append("--\(boundary)--\r\n".data(using: .utf8)!)
            req.httpBody = body
            headers["Content-Type"] = "multipart/form-data; boundary=\(boundary)"
        } else if let b64 = call.getString("bodyBase64") {
            req.httpBody = Data(base64Encoded: b64)
        } else if let b = call.getString("body") {
            req.httpBody = Data(b.utf8)
        }
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        return req
    }

    private func headerDict(_ r: URLResponse?) -> [String: String] {
        var out: [String: String] = [:]
        if let h = r as? HTTPURLResponse { for (k, v) in h.allHeaderFields { out[String(describing: k).lowercased()] = String(describing: v) } }
        return out
    }

    private func mapError(_ e: Error) -> ZinoError {
        let ns = e as NSError
        if ns.code == NSURLErrorCancelled { return ZinoError(.cancelled, "Cancelled") }
        if ns.code == NSURLErrorTimedOut { return ZinoError(.timeout, "The request timed out.") }
        if [NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorDNSLookupFailed].contains(ns.code) {
            return ZinoError(.network, "Network error: \(e.localizedDescription)")
        }
        return ZinoError(.network, e.localizedDescription)
    }

    // MARK: request

    @objc func request(_ call: CAPPluginCall) {
        let req: URLRequest
        do { req = try buildRequest(call) } catch { call.fail(error); return }
        let type = call.getString("responseType") ?? "text"
        if type == "file" {
            guard let save = call.getString("saveToPath"), let dest = try? AppStorage.url(save) else {
                call.fail(ZinoError(.invalidArgument, "saveToPath required")); return
            }
            plainSession.downloadTask(with: req) { tmp, resp, err in
                if let err { call.fail(self.mapError(err)); return }
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                guard let tmp else { call.fail(ZinoError(.network, "Empty download")); return }
                do {
                    if status < 200 || status >= 300 {
                        let body = (try? String(contentsOf: tmp, encoding: .utf8)) ?? ""
                        call.resolve(["status": status, "headers": self.headerDict(resp), "body": String(body.prefix(4000))])
                        return
                    }
                    try AppStorage.ensureParent(dest)
                    if FileManager.default.fileExists(atPath: dest.path) { try FileManager.default.removeItem(at: dest) }
                    try FileManager.default.moveItem(at: tmp, to: dest)
                    call.resolve(["status": status, "headers": self.headerDict(resp), "body": "", "filePath": dest.path])
                } catch { call.fail(error) }
            }.resume()
            return
        }
        plainSession.dataTask(with: req) { data, resp, err in
            if let err { call.fail(self.mapError(err)); return }
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let d = data ?? Data()
            let body = type == "base64" ? d.base64EncodedString() : String(decoding: d, as: UTF8.self)
            call.resolve(["status": status, "headers": self.headerDict(resp), "body": body])
        }.resume()
    }

    // MARK: streaming

    @objc func stream(_ call: CAPPluginCall) {
        guard let streamId = call.getString("streamId") else { call.fail(ZinoError(.invalidArgument, "streamId required")); return }
        let req: URLRequest
        do { req = try buildRequest(call) } catch { call.fail(error); return }
        let task = streamSession.dataTask(with: req)
        lock.lock()
        streams[task.taskIdentifier] = StreamState(id: streamId)
        tasksById[streamId] = task
        lock.unlock()
        task.resume()
        call.resolve()
    }

    @objc func cancel(_ call: CAPPluginCall) {
        lock.lock()
        let t = tasksById[call.getString("streamId") ?? ""]
        lock.unlock()
        t?.cancel()
        call.resolve()
    }

    private func state(_ task: URLSessionTask) -> StreamState? {
        lock.lock()
        defer { lock.unlock() }
        return streams[task.taskIdentifier]
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if let s = state(dataTask) {
            s.status = (response as? HTTPURLResponse)?.statusCode ?? 0
            s.isError = s.status < 200 || s.status >= 300
            notifyListeners("response", data: ["streamId": s.id, "status": s.status, "headers": headerDict(response)])
        }
        completionHandler(.allow)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let s = state(dataTask) else { return }
        if s.isError {
            if s.errorBody.count < 200_000 { s.errorBody.append(data) }
            return
        }
        let text = s.utf8.append([UInt8](data))
        if !text.isEmpty { notifyListeners("chunk", data: ["streamId": s.id, "data": text]) }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let s = state(task) else { return }
        lock.lock()
        streams.removeValue(forKey: task.taskIdentifier)
        tasksById.removeValue(forKey: s.id)
        lock.unlock()
        let rest = s.utf8.flush()
        if !rest.isEmpty && !s.isError { notifyListeners("chunk", data: ["streamId": s.id, "data": rest]) }
        var payload: [String: Any] = ["streamId": s.id, "status": s.status]
        if let error {
            let z = mapError(error)
            payload["error"] = z.code == .cancelled ? "cancelled" : z.message
        }
        if s.isError { payload["body"] = String(decoding: s.errorBody, as: UTF8.self) }
        notifyListeners("end", data: payload)
    }
}
