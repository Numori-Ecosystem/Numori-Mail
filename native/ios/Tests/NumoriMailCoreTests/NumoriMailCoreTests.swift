import XCTest
import NumoriMailCore

/// The Rust core through its Swift bindings, on the simulator, against the
/// development Stalwart (npm run dev:db && npm run dev:mail:setup). The
/// full contract suite runs in JavaScript (npm test); this checks the
/// binding itself: async calls, JSON in and out, events, the allowlist.
final class NumoriMailCoreTests: XCTestCase {
    private final class Events: MailEvents, @unchecked Sendable {
        func onEvent(payload: String) {}
    }

    private let core = MailCore(events: Events())

    private func parse(_ text: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    }

    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
    }

    private func stalwartCertificate() async throws -> String {
        let probe = try parse(await core.probeCertificate(server: json(["host": "127.0.0.1", "port": 10993])))
        guard probe["ok"] as? Bool == true, let cert = probe["value"] as? [String: Any], let pem = cert["pem"] as? String else {
            throw XCTSkip("The development Stalwart is not running")
        }
        XCTAssertEqual(cert["trusted"] as? Bool, false, "a self-signed certificate is not trusted by default")
        return pem
    }

    func testSignsInWithAPinnedCertificate() async throws {
        let pem = try await stalwartCertificate()
        let config: [String: Any] = [
            "protocol": "imap",
            "incoming": ["host": "127.0.0.1", "port": 10993, "security": "tls", "username": "contract-i", "trustedCertificate": pem],
            "auth": ["method": "password", "password": "numori-contract-i"]
        ]
        let opened = try parse(await core.open(config: json(config)))
        let id = try XCTUnwrap(opened["value"] as? String)
        defer { Task { [core] in _ = await core.close(sessionId: id) } }

        let connected = try parse(await core.call(sessionId: id, method: "connect", args: "[]"))
        XCTAssertEqual(connected["ok"] as? Bool, true, "\(connected)")
        let folders = try parse(await core.call(sessionId: id, method: "listFolders", args: "[]"))
        let paths = (folders["value"] as? [[String: Any]])?.compactMap { $0["path"] as? String } ?? []
        XCTAssertTrue(paths.contains("INBOX"), "\(folders)")
    }

    func testRefusesAnUntrustedCertificate() async throws {
        _ = try await stalwartCertificate()
        let config: [String: Any] = [
            "protocol": "imap",
            "incoming": ["host": "127.0.0.1", "port": 10993, "security": "tls", "username": "contract-i"],
            "auth": ["method": "password", "password": "numori-contract-i"]
        ]
        let opened = try parse(await core.open(config: json(config)))
        let id = try XCTUnwrap(opened["value"] as? String)
        let connected = try parse(await core.call(sessionId: id, method: "connect", args: "[]"))
        XCTAssertEqual(connected["ok"] as? Bool, false)
        XCTAssertEqual((connected["error"] as? [String: Any])?["code"] as? String, "TLS_ERROR")
        _ = await core.close(sessionId: id)
    }

    func testRefusesMethodsOutsideTheAllowlist() async throws {
        let reply = try parse(await core.call(sessionId: "nobody", method: "deleteEverything", args: "[]"))
        XCTAssertEqual(reply["ok"] as? Bool, false)
        XCTAssertEqual((reply["error"] as? [String: Any])?["code"] as? String, "PROTOCOL_ERROR")
    }

    func testReachable() async throws {
        _ = try await stalwartCertificate()
        let open = try parse(await core.reachable(server: json(["host": "127.0.0.1", "port": 10993, "security": "tls"])))
        XCTAssertEqual(open["value"] as? Bool, true)
        let closed = try parse(await core.reachable(server: json(["host": "127.0.0.1", "port": 9, "security": "none"])))
        XCTAssertEqual(closed["value"] as? Bool, false)
    }
}
