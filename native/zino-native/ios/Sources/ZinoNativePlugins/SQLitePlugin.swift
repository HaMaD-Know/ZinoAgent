import Foundation
import Capacitor
import SQLite3

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/// System SQLite (WAL) in app-private storage. Parameters are always bound, never interpolated.
@objc(ZinoSQLitePlugin)
public class ZinoSQLitePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZinoSQLitePlugin"
    public let jsName = "ZinoSQLite"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "run", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "query", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transaction", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise)
    ]

    private var db: OpaquePointer?
    private let queue = DispatchQueue(label: "zino.sqlite")

    private func lastError() -> String {
        guard let db else { return "database not open" }
        return String(cString: sqlite3_errmsg(db))
    }

    @objc func open(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? "zinoagent.sqlite"
        queue.async {
            do {
                if self.db != nil { call.resolve(); return }
                let url = try AppStorage.url("db/\(name)")
                try AppStorage.ensureParent(url)
                var handle: OpaquePointer?
                let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
                guard sqlite3_open_v2(url.path, &handle, flags, nil) == SQLITE_OK, let h = handle else {
                    throw ZinoError(.database, "Could not open database.")
                }
                self.db = h
                sqlite3_exec(h, "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;", nil, nil, nil)
                sqlite3_busy_timeout(h, 5000)
                call.resolve()
            } catch {
                call.fail(error)
            }
        }
    }

    private func bind(_ stmt: OpaquePointer, _ params: [Any]) throws {
        for (i, p) in params.enumerated() {
            let idx = Int32(i + 1)
            let rc: Int32
            switch p {
            case is NSNull: rc = sqlite3_bind_null(stmt, idx)
            case let n as NSNumber:
                if CFNumberIsFloatType(n as CFNumber) { rc = sqlite3_bind_double(stmt, idx, n.doubleValue) }
                else { rc = sqlite3_bind_int64(stmt, idx, n.int64Value) }
            case let s as String: rc = sqlite3_bind_text(stmt, idx, s, -1, SQLITE_TRANSIENT)
            default: rc = sqlite3_bind_text(stmt, idx, "\(p)", -1, SQLITE_TRANSIENT)
            }
            if rc != SQLITE_OK { throw ZinoError(.database, "Bind failed: \(lastError())") }
        }
    }

    private func execute(_ sql: String, _ params: [Any], collect: Bool) throws -> (rows: [[String: Any]], changes: Int) {
        guard let db else { throw ZinoError(.database, "Database is not open.") }
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let s = stmt else {
            throw ZinoError(.database, lastError())
        }
        defer { sqlite3_finalize(s) }
        try bind(s, params)
        var rows: [[String: Any]] = []
        while true {
            let rc = sqlite3_step(s)
            if rc == SQLITE_ROW {
                guard collect else { continue }
                var row: [String: Any] = [:]
                for c in 0..<sqlite3_column_count(s) {
                    let name = String(cString: sqlite3_column_name(s, c))
                    switch sqlite3_column_type(s, c) {
                    case SQLITE_INTEGER: row[name] = sqlite3_column_int64(s, c)
                    case SQLITE_FLOAT: row[name] = sqlite3_column_double(s, c)
                    case SQLITE_NULL: row[name] = NSNull()
                    case SQLITE_BLOB:
                        let n = Int(sqlite3_column_bytes(s, c))
                        if let p = sqlite3_column_blob(s, c) { row[name] = Data(bytes: p, count: n).base64EncodedString() } else { row[name] = NSNull() }
                    default:
                        if let t = sqlite3_column_text(s, c) { row[name] = String(cString: t) } else { row[name] = NSNull() }
                    }
                }
                rows.append(row)
            } else if rc == SQLITE_DONE {
                break
            } else {
                throw ZinoError(.database, lastError())
            }
        }
        return (rows, Int(sqlite3_changes(db)))
    }

    @objc func run(_ call: CAPPluginCall) {
        let sql = call.getString("sql") ?? ""
        let params = call.getArray("params") ?? []
        queue.async {
            do {
                let r = try self.execute(sql, params, collect: false)
                call.resolve(["changes": r.changes])
            } catch { call.fail(error) }
        }
    }

    @objc func query(_ call: CAPPluginCall) {
        let sql = call.getString("sql") ?? ""
        let params = call.getArray("params") ?? []
        queue.async {
            do {
                let r = try self.execute(sql, params, collect: true)
                call.resolve(["rows": r.rows])
            } catch { call.fail(error) }
        }
    }

    @objc func transaction(_ call: CAPPluginCall) {
        let statements = call.getArray("statements") as? [[String: Any]] ?? []
        queue.async {
            guard let db = self.db else { call.fail(ZinoError(.database, "Database is not open.")); return }
            sqlite3_exec(db, "BEGIN IMMEDIATE", nil, nil, nil)
            do {
                for st in statements {
                    _ = try self.execute(st["sql"] as? String ?? "", st["params"] as? [Any] ?? [], collect: false)
                }
                if sqlite3_exec(db, "COMMIT", nil, nil, nil) != SQLITE_OK { throw ZinoError(.database, self.lastError()) }
                call.resolve()
            } catch {
                sqlite3_exec(db, "ROLLBACK", nil, nil, nil)
                call.fail(error)
            }
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        queue.async {
            if let db = self.db { sqlite3_close(db) }
            self.db = nil
            call.resolve()
        }
    }
}
