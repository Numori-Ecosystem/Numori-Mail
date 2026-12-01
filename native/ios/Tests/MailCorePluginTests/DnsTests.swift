import XCTest
@testable import MailCorePlugin

/// The system resolver lookups account discovery uses. Needs a network.
final class DnsTests: XCTestCase {
    private func query(_ name: String, _ type: String) async -> [Data] {
        await withCheckedContinuation { continuation in
            Dns.query(name: name, type: Dns.types[type]!) { continuation.resume(returning: $0) }
        }
    }

    func testFindsSrvAndMxRecords() async throws {
        let srv = await query("_imaps._tcp.gmail.com", "SRV")
        try XCTSkipIf(srv.isEmpty, "No network, or the resolver answered nothing")
        // priority, weight, port (993), then the target name.
        XCTAssertGreaterThan(srv[0].count, 6)
        XCTAssertEqual(Int(srv[0][4]) << 8 | Int(srv[0][5]), 993)
        let mx = await query("gmail.com", "MX")
        XCTAssertFalse(mx.isEmpty)
    }

    func testAnswersQuicklyWhenThereAreNoRecords() async {
        let started = Date()
        let none = await query("_imaps._tcp.example.org", "SRV")
        XCTAssertTrue(none.isEmpty)
        XCTAssertLessThanOrEqual(Date().timeIntervalSince(started), Dns.timeout + 1)
    }

    func testValidatesNames() {
        XCTAssertTrue(Dns.validName("_imaps._tcp.example.org"))
        XCTAssertFalse(Dns.validName(""))
        XCTAssertFalse(Dns.validName("bad name!"))
        XCTAssertFalse(Dns.validName("exämple.org"))
        XCTAssertFalse(Dns.validName(String(repeating: "a", count: 254)))
    }
}
