import Foundation
import Capacitor
import NumoriMailCore

/// The Rust mail core (mail-core/) for the app's JavaScript
/// (app/mail/transports/capacitor.js). Every method takes and returns the
/// core's JSON strings unchanged: the core validates its input itself, as
/// the desktop's main process does, because the page is not trusted with
/// more than asking.
///
/// Push and dropped connections arrive as `event` notifications carrying
/// the core's event JSON.
@objc(MailCorePlugin)
public class MailCorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MailCorePlugin"
    public let jsName = "MailCore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "call", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "idle", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unidle", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "probeCertificate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "test", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reachable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resolve", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpOpen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpStream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpUnstream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpClose", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "oauthExchange", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "buildInfo", returnType: CAPPluginReturnPromise)
    ]

    private static let failed =
        #"{"ok":false,"error":{"code":"PROTOCOL_ERROR","message":"The mail core failed"}}"#

    private lazy var core = MailCore(events: Events(plugin: self))

    /// Forwards the core's events to the page. Holds the plugin weakly: the
    /// core lives as long as the plugin, not the other way round.
    private final class Events: MailEvents, @unchecked Sendable {
        weak var plugin: MailCorePlugin?
        init(plugin: MailCorePlugin) { self.plugin = plugin }
        func onEvent(payload: String) {
            plugin?.notifyListeners("event", data: ["payload": payload])
        }
    }

    /// Run `work` and resolve with `{ reply }`.
    private func reply(_ call: CAPPluginCall, _ work: @escaping @Sendable (MailCore) async -> String) {
        let core = self.core
        Task.detached {
            let reply = await work(core)
            call.resolve(["reply": reply])
        }
    }

    @objc func open(_ call: CAPPluginCall) {
        let config = call.getString("config") ?? ""
        reply(call) { await $0.open(config: config) }
    }

    @objc func call(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId") ?? ""
        let method = call.getString("method") ?? ""
        let args = call.getString("args") ?? ""
        reply(call) { await $0.call(sessionId: sessionId, method: method, args: args) }
    }

    @objc func idle(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId") ?? ""
        let path = call.getString("path") ?? ""
        reply(call) { await $0.idle(sessionId: sessionId, path: path) }
    }

    @objc func unidle(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId") ?? ""
        let idleId = call.getString("idleId") ?? ""
        reply(call) { await $0.unidle(sessionId: sessionId, idleId: idleId) }
    }

    @objc func close(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId") ?? ""
        reply(call) { await $0.close(sessionId: sessionId) }
    }

    @objc func probeCertificate(_ call: CAPPluginCall) {
        let server = call.getString("server") ?? ""
        reply(call) { await $0.probeCertificate(server: server) }
    }

    @objc func test(_ call: CAPPluginCall) {
        let config = call.getString("config") ?? ""
        reply(call) { await $0.test(config: config) }
    }

    @objc func reachable(_ call: CAPPluginCall) {
        let server = call.getString("server") ?? ""
        reply(call) { await $0.reachable(server: server) }
    }

    // ── HTTPS for JMAP and EWS (mail-core/src/http.rs) ──

    @objc func httpOpen(_ call: CAPPluginCall) {
        let options = call.getString("options") ?? ""
        reply(call) { await $0.httpOpen(options: options) }
    }

    @objc func httpRequest(_ call: CAPPluginCall) {
        let httpId = call.getString("httpId") ?? ""
        let request = call.getString("request") ?? ""
        reply(call) { await $0.httpRequest(httpId: httpId, request: request) }
    }

    @objc func httpStream(_ call: CAPPluginCall) {
        let httpId = call.getString("httpId") ?? ""
        let streamId = call.getString("streamId") ?? ""
        let request = call.getString("request") ?? ""
        reply(call) { await $0.httpStream(httpId: httpId, streamId: streamId, request: request) }
    }

    @objc func httpUnstream(_ call: CAPPluginCall) {
        let httpId = call.getString("httpId") ?? ""
        let streamId = call.getString("streamId") ?? ""
        reply(call) { await $0.httpUnstream(httpId: httpId, streamId: streamId) }
    }

    @objc func httpClose(_ call: CAPPluginCall) {
        let httpId = call.getString("httpId") ?? ""
        reply(call) { await $0.httpClose(httpId: httpId) }
    }

    // ── Signing in with a provider ──

    /// The code from the browser, exchanged by the core, which keeps the tokens.
    @objc func oauthExchange(_ call: CAPPluginCall) {
        let request = call.getString("request") ?? ""
        reply(call) { await $0.oauthExchange(request: request) }
    }

    private lazy var browser = OAuthBrowser()

    /// `{ url, callbackScheme }` → `{ url }`: the redirect the provider made.
    @objc func authorize(_ call: CAPPluginCall) {
        let window = bridge?.webView?.window
        browser.authorize(call, window: window)
    }

    /// `{ debug }`: whether this is a debug build (development sign-in is allowed only there).
    @objc func buildInfo(_ call: CAPPluginCall) {
        #if DEBUG
        call.resolve(["debug": true])
        #else
        call.resolve(["debug": false])
        #endif
    }

    /// `{ name, type: 'SRV' | 'MX' }` → `{ records }`: each answer's record
    /// data, base64, from the system resolver.
    @objc func resolve(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? ""
        guard let type = Dns.types[call.getString("type") ?? ""], Dns.validName(name) else {
            call.reject("Invalid DNS query")
            return
        }
        Dns.query(name: name, type: type) { records in
            call.resolve(["records": records.map { $0.base64EncodedString() }])
        }
    }
}
