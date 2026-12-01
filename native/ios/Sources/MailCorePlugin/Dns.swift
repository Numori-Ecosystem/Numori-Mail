import Foundation
import dnssd

/// SRV and MX lookups through the system resolver, for account discovery.
/// The app parses the record data (app/mail/setup/dnsMessage.js).
final class Dns: @unchecked Sendable {
    static let types: [String: UInt16] = [
        "SRV": UInt16(kDNSServiceType_SRV),
        "MX": UInt16(kDNSServiceType_MX)
    ]
    static let timeout: TimeInterval = 4

    static func validName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 253 && name.unicodeScalars.allSatisfy {
            $0.isASCII && (CharacterSet.alphanumerics.contains($0) || "._-".unicodeScalars.contains($0))
        }
    }

    /// Calls `done` exactly once, on a background queue: with the answers'
    /// record data, empty when there are none or the lookup failed.
    static func query(name: String, type: UInt16, done: @escaping ([Data]) -> Void) {
        Dns(type: type, done: done).start(name: name)
    }

    private let queue = DispatchQueue(label: "mail.numori.dns")
    private let type: UInt16
    private var ref: DNSServiceRef?
    private var records: [Data] = []
    private var done: (([Data]) -> Void)?
    /// Keeps this query alive until it finishes.
    private var retainedSelf: Dns?

    private init(type: UInt16, done: @escaping ([Data]) -> Void) {
        self.type = type
        self.done = done
    }

    private static let reply: DNSServiceQueryRecordReply = { _, flags, _, error, _, rrtype, _, length, data, _, context in
        guard let context else { return }
        let query = Unmanaged<Dns>.fromOpaque(context).takeUnretainedValue()
        if error == kDNSServiceErr_NoError, rrtype == query.type, let data, flags & DNSServiceFlags(kDNSServiceFlagsAdd) != 0 {
            query.records.append(Data(bytes: data, count: Int(length)))
        }
        // No such record, a failure, or the end of this batch of answers.
        if error != kDNSServiceErr_NoError || flags & DNSServiceFlags(kDNSServiceFlagsMoreComing) == 0 {
            query.finish()
        }
    }

    private func start(name: String) {
        retainedSelf = self
        queue.async {
            let flags = DNSServiceFlags(kDNSServiceFlagsReturnIntermediates | kDNSServiceFlagsTimeout)
            let context = Unmanaged.passUnretained(self).toOpaque()
            let status = DNSServiceQueryRecord(
                &self.ref, flags, 0, name, self.type, UInt16(kDNSServiceClass_IN), Dns.reply, context)
            guard status == kDNSServiceErr_NoError, let ref = self.ref else {
                self.ref = nil
                self.finish()
                return
            }
            DNSServiceSetDispatchQueue(ref, self.queue)
            self.queue.asyncAfter(deadline: .now() + Dns.timeout) { self.finish() }
        }
    }

    /// Runs on `queue`.
    private func finish() {
        guard let done else { return }
        self.done = nil
        if let ref { DNSServiceRefDeallocate(ref) }
        ref = nil
        let records = self.records
        done(records)
        retainedSelf = nil
    }
}
