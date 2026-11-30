import Foundation
import Capacitor
import WebKit
import UIKit

/// In-app browser: a native WKWebView per chat, laid over the dock panel at the rect the
/// web UI reports. The agent can read page text, list links and take screenshots.
@objc(ZinoBrowserPlugin)
public class ZinoBrowserPlugin: CAPPlugin, CAPBridgedPlugin, WKNavigationDelegate {
    public let identifier = "ZinoBrowserPlugin"
    public let jsName = "ZinoBrowser"
    public let pluginMethods: [CAPPluginMethod] = [
        "open", "setRect", "setVisible", "navigate", "back", "forward", "reload", "close", "readText", "links", "find", "screenshot", "clearData"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private var views: [String: WKWebView] = [:]
    private var observers: [String: [NSKeyValueObservation]] = [:]

    private func rect(_ call: CAPPluginCall) -> CGRect {
        let r = call.getObject("rect") ?? [:]
        func v(_ k: String) -> CGFloat { CGFloat((r[k] as? NSNumber)?.doubleValue ?? 0) }
        return CGRect(x: v("x"), y: v("y"), width: max(1, v("width")), height: max(1, v("height")))
    }

    private func view(_ call: CAPPluginCall) throws -> WKWebView {
        guard let id = call.getString("viewId"), let v = views[id] else { throw ZinoError(.notFound, "Browser view not open.") }
        return v
    }

    private func emit(_ id: String, _ w: WKWebView) {
        notifyListeners("state", data: [
            "viewId": id, "url": w.url?.absoluteString ?? "", "title": w.title ?? "", "loading": w.isLoading,
            "canGoBack": w.canGoBack, "canGoForward": w.canGoForward, "progress": w.estimatedProgress
        ])
    }

    private func load(_ w: WKWebView, _ s: String, readAccess: String?) {
        guard let url = URL(string: s) else { return }
        if url.isFileURL {
            let files = bridge?.plugin(withName: "ZinoFiles") as? ZinoFilesPlugin
            let scope = readAccess.flatMap { files?.folderRootURL($0) } ?? url.deletingLastPathComponent()
            w.loadFileURL(url, allowingReadAccessTo: scope)
        } else if ["http", "https"].contains(url.scheme ?? "") {
            w.load(URLRequest(url: url))
        } else if s == "about:blank" {
            w.loadHTMLString("", baseURL: nil)
        }
    }

    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let id = call.getString("viewId"), let host = self.bridge?.viewController?.view else { call.fail(ZinoError(.unknown, "No host view")); return }
            if let existing = self.views[id] {
                existing.frame = self.rect(call)
                existing.isHidden = false
                call.resolve()
                return
            }
            let cfg = WKWebViewConfiguration()
            cfg.allowsInlineMediaPlayback = true
            cfg.websiteDataStore = .default()
            let w = WKWebView(frame: self.rect(call), configuration: cfg)
            w.navigationDelegate = self
            w.allowsBackForwardNavigationGestures = true
            w.layer.cornerRadius = 0
            w.accessibilityIdentifier = id
            host.addSubview(w)
            self.views[id] = w
            let emit: (WKWebView) -> Void = { [weak self] web in self?.emit(id, web) }
            self.observers[id] = [
                w.observe(\.url) { web, _ in emit(web) }, w.observe(\.title) { web, _ in emit(web) }, w.observe(\.isLoading) { web, _ in emit(web) },
                w.observe(\.estimatedProgress) { web, _ in emit(web) }, w.observe(\.canGoBack) { web, _ in emit(web) }
            ]
            self.load(w, call.getString("url") ?? "about:blank", readAccess: nil)
            call.resolve()
        }
    }

    @objc func setRect(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            do { try self.view(call).frame = self.rect(call); call.resolve() } catch { call.fail(error) }
        }
    }

    @objc func setVisible(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            do { try self.view(call).isHidden = !(call.getBool("visible") ?? true); call.resolve() } catch { call.fail(error) }
        }
    }

    @objc func navigate(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            do { self.load(try self.view(call), call.getString("url") ?? "", readAccess: call.getString("allowReadAccessTo")); call.resolve() } catch { call.fail(error) }
        }
    }

    @objc func back(_ call: CAPPluginCall) { DispatchQueue.main.async { (try? self.view(call))?.goBack(); call.resolve() } }
    @objc func forward(_ call: CAPPluginCall) { DispatchQueue.main.async { (try? self.view(call))?.goForward(); call.resolve() } }
    @objc func reload(_ call: CAPPluginCall) { DispatchQueue.main.async { (try? self.view(call))?.reload(); call.resolve() } }

    @objc func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let id = call.getString("viewId") ?? ""
            self.views[id]?.removeFromSuperview()
            self.views.removeValue(forKey: id)
            self.observers.removeValue(forKey: id)
            call.resolve()
        }
    }

    private func js(_ call: CAPPluginCall, _ script: String, _ done: @escaping (Any?) -> Void) {
        DispatchQueue.main.async {
            do {
                try self.view(call).evaluateJavaScript(script) { r, e in
                    if let e { call.fail(ZinoError(.unknown, "Page script failed: \(e.localizedDescription)")) } else { done(r) }
                }
            } catch { call.fail(error) }
        }
    }

    @objc func readText(_ call: CAPPluginCall) {
        let max = call.getInt("maxChars") ?? 20000
        js(call, "JSON.stringify({t: document.title, u: location.href, x: (document.body ? document.body.innerText : '').slice(0, \(max))})") { r in
            let d = (r as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] } ?? [:]
            call.resolve(["title": d["t"] as? String ?? "", "url": d["u"] as? String ?? "", "text": d["x"] as? String ?? ""])
        }
    }

    @objc func links(_ call: CAPPluginCall) {
        js(call, "JSON.stringify(Array.from(document.links).slice(0, 500).map(a => ({text: (a.innerText || '').trim().slice(0, 120), href: a.href})))") { r in
            let arr = (r as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [[String: Any]] } ?? []
            call.resolve(["links": arr])
        }
    }

    @objc func find(_ call: CAPPluginCall) {
        let q = (call.getString("query") ?? "").replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")
        js(call, "(document.body ? document.body.innerText.toLowerCase().split('\(q.lowercased())').length - 1 : 0)") { r in
            call.resolve(["matches": (r as? NSNumber)?.intValue ?? 0])
        }
    }

    @objc func screenshot(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            do {
                let w = try self.view(call)
                let cfg = WKSnapshotConfiguration()
                w.takeSnapshot(with: cfg) { img, err in
                    guard let img, let png = img.pngData() else { call.fail(ZinoError(.unknown, err?.localizedDescription ?? "Snapshot failed")); return }
                    call.resolve(["base64": png.base64EncodedString(), "width": Int(img.size.width * img.scale), "height": Int(img.size.height * img.scale)])
                }
            } catch { call.fail(error) }
        }
    }

    @objc func clearData(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) { call.resolve() }
        }
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let id = webView.accessibilityIdentifier { emit(id, webView) }
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if let id = webView.accessibilityIdentifier { emit(id, webView) }
    }
}
