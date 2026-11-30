import Foundation
import Capacitor
import Security

/// Stores API keys / tokens in the iOS Keychain (this device only, after first unlock).
/// Secrets are never returned to JavaScript; only SecureHTTPPlugin reads them to sign requests.
enum ZinoKeychain {
    static let service = "com.zinoagent.credentials"

    static func set(_ id: String, _ secret: String) throws {
        let data = Data(secret.utf8)
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: id]
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let st = SecItemAdd(add as CFDictionary, nil)
        guard st == errSecSuccess else { throw ZinoError(.unknown, "Keychain write failed (\(st)).") }
    }

    static func get(_ id: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: id,
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func delete(_ id: String) {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: id]
        SecItemDelete(query as CFDictionary)
    }

    static func list() -> [String] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return [] }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }
    }
}

@objc(ZinoKeychainPlugin)
public class ZinoKeychainPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZinoKeychainPlugin"
    public let jsName = "ZinoKeychain"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "has", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "delete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise)
    ]

    @objc func set(_ call: CAPPluginCall) {
        do {
            try ZinoKeychain.set(try call.requireString("id"), try call.requireString("secret"))
            call.resolve()
        } catch { call.fail(error) }
    }
    @objc func has(_ call: CAPPluginCall) {
        call.resolve(["exists": ZinoKeychain.get(call.getString("id") ?? "") != nil])
    }
    @objc func delete(_ call: CAPPluginCall) {
        ZinoKeychain.delete(call.getString("id") ?? "")
        call.resolve()
    }
    @objc func list(_ call: CAPPluginCall) {
        call.resolve(["ids": ZinoKeychain.list()])
    }
}
