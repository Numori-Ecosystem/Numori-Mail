package mail.numori.plugin

import android.content.pm.ApplicationInfo
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import mail.numori.core.MailCore
import mail.numori.core.MailEvents

/**
 * The Rust mail core (mail-core/) for the app's JavaScript
 * (app/mail/transports/capacitor.js). Every method takes and returns the
 * core's JSON strings unchanged: the core validates its input itself, as the
 * desktop's main process does, because the page is not trusted with more
 * than asking.
 *
 * Push and dropped connections arrive as `event` notifications carrying the
 * core's event JSON.
 */
@CapacitorPlugin(name = "MailCore")
class MailCorePlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val core: MailCore by lazy {
        MailCore(
            object : MailEvents {
                override fun onEvent(payload: String) {
                    notifyListeners("event", JSObject().put("payload", payload))
                }
            },
        )
    }

    private val dns by lazy { Dns(scope) }

    /** Run [work] off the main thread and resolve with `{ reply }`. */
    private fun reply(call: PluginCall, work: suspend (MailCore) -> String) {
        scope.launch {
            val reply =
                try {
                    work(core)
                } catch (e: Exception) {
                    FAILED
                }
            call.resolve(JSObject().put("reply", reply))
        }
    }

    private fun PluginCall.text(name: String): String = getString(name) ?: ""

    @PluginMethod
    fun open(call: PluginCall) = reply(call) { it.open(call.text("config")) }

    @PluginMethod
    fun call(call: PluginCall) =
        reply(call) { it.call(call.text("sessionId"), call.text("method"), call.text("args")) }

    @PluginMethod
    fun idle(call: PluginCall) = reply(call) { it.idle(call.text("sessionId"), call.text("path")) }

    @PluginMethod
    fun unidle(call: PluginCall) =
        reply(call) { it.unidle(call.text("sessionId"), call.text("idleId")) }

    @PluginMethod
    fun close(call: PluginCall) = reply(call) { it.close(call.text("sessionId")) }

    @PluginMethod
    fun probeCertificate(call: PluginCall) =
        reply(call) { it.probeCertificate(call.text("server")) }

    @PluginMethod
    fun test(call: PluginCall) = reply(call) { it.test(call.text("config")) }

    @PluginMethod
    fun reachable(call: PluginCall) = reply(call) { it.reachable(call.text("server")) }

    // ── HTTPS for JMAP and EWS (mail-core/src/http.rs) ──

    @PluginMethod
    fun httpOpen(call: PluginCall) = reply(call) { it.httpOpen(call.text("options")) }

    @PluginMethod
    fun httpRequest(call: PluginCall) =
        reply(call) { it.httpRequest(call.text("httpId"), call.text("request")) }

    @PluginMethod
    fun httpStream(call: PluginCall) =
        reply(call) {
            it.httpStream(call.text("httpId"), call.text("streamId"), call.text("request"))
        }

    @PluginMethod
    fun httpUnstream(call: PluginCall) =
        reply(call) { it.httpUnstream(call.text("httpId"), call.text("streamId")) }

    @PluginMethod
    fun httpClose(call: PluginCall) = reply(call) { it.httpClose(call.text("httpId")) }

    // ── Signing in with a provider ──

    /** The code from the browser, exchanged by the core, which keeps the tokens. */
    @PluginMethod
    fun oauthExchange(call: PluginCall) = reply(call) { it.oauthExchange(call.text("request")) }

    private val browser by lazy { OAuthBrowser(this) }

    /** `{ url, callbackScheme }` → `{ url }`: the redirect the provider made. */
    @PluginMethod
    fun authorize(call: PluginCall) = browser.authorize(call)

    /** `{ debug }`: whether this is a debuggable build (development sign-in is allowed only there). */
    @PluginMethod
    fun buildInfo(call: PluginCall) {
        val debug = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        call.resolve(JSObject().put("debug", debug))
    }

    override fun handleOnResume() {
        super.handleOnResume()
        browser.onResume()
    }

    override fun handleOnPause() {
        super.handleOnPause()
        browser.onPause()
    }

    /**
     * `{ name, type: 'SRV' | 'MX' }` → `{ message }`: the system resolver's
     * answer as a base64 DNS message, or null when there is none (or on
     * Android before 10, which has no API for these records).
     */
    @PluginMethod
    fun resolve(call: PluginCall) {
        val name = call.text("name")
        val type = Dns.TYPES[call.text("type")]
        if (type == null || !Dns.validName(name)) {
            call.reject("Invalid DNS query")
            return
        }
        dns.query(name, type) { message -> call.resolve(JSObject().put("message", message)) }
    }

    internal fun isDebuggable() =
        (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    private companion object {
        const val FAILED =
            """{"ok":false,"error":{"code":"PROTOCOL_ERROR","message":"The mail core failed"}}"""
    }
}
