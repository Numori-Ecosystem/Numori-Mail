package mail.numori.plugin

import android.Manifest
import android.content.pm.ApplicationInfo
import android.os.Build
import com.getcapacitor.PermissionState
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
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
@CapacitorPlugin(
    name = "MailCore",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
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

    // ── New-mail notifications ──

    private val notifier by lazy { Notifier(context) }

    /** `{ id, title, body, url, accountId?, channelName? }`: a new-mail notification. */
    @PluginMethod
    fun notify(call: PluginCall) {
        val id = call.getString("id")?.take(1024) ?: ""
        val title = call.getString("title")?.take(200) ?: ""
        val url = call.getString("url") ?: ""
        if (id.isEmpty() || title.isEmpty() || !url.startsWith("mail.numori.app://open?") || url.length > 4096) {
            call.reject("Invalid notification")
            return
        }
        val shown = notifier.show(
            id,
            title,
            call.getString("body")?.take(500) ?: "",
            url,
            call.getString("accountId"),
            call.getString("channelName") ?: "New mail",
        )
        call.resolve(JSObject().put("shown", shown))
    }

    private fun notificationState(): String =
        when {
            notifier.enabled() -> "granted"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                getPermissionState("notifications") == PermissionState.PROMPT -> "prompt"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                getPermissionState("notifications") == PermissionState.PROMPT_WITH_RATIONALE -> "prompt"
            else -> "denied"
        }

    /** `{ state: 'granted' | 'denied' | 'prompt' }`. */
    @PluginMethod
    fun notificationPermission(call: PluginCall) {
        call.resolve(JSObject().put("state", notificationState()))
    }

    /** Ask (Android 13 and later); `{ state }` afterwards. */
    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && notificationState() == "prompt") {
            requestPermissionForAlias("notifications", call, "notificationPermissionAnswered")
        } else {
            call.resolve(JSObject().put("state", notificationState()))
        }
    }

    @PermissionCallback
    private fun notificationPermissionAnswered(call: PluginCall) {
        call.resolve(JSObject().put("state", notificationState()))
    }

    // ── Checking for new mail in the background (Background.kt) ──

    /** `{ snapshot }`: what to check while the app is closed (null: nothing). */
    @PluginMethod
    fun setBackgroundChecks(call: PluginCall) {
        val snapshot = call.getString("snapshot")
        if (snapshot != null && snapshot.length > 2_000_000) {
            call.reject("Snapshot too large")
            return
        }
        scope.launch {
            try {
                Background.setSnapshot(context, core, snapshot)
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: "Could not store the background checks")
            }
        }
    }

    /** `{ keys }` → `{ fresh }`: the keys nobody announced yet, now claimed. */
    @PluginMethod
    fun claimNotified(call: PluginCall) {
        val array = call.getArray("keys")
        val keys = (0 until (array?.length() ?: 0)).mapNotNull { array?.optString(it) }.filter { it.isNotEmpty() && it.length <= 2048 }.take(500)
        scope.launch {
            val fresh = Background.claim(context, keys)
            call.resolve(JSObject().put("fresh", com.getcapacitor.JSArray(fresh)))
        }
    }

    /** `{ updates }`: what the background checks learned for the app (rotated refresh tokens), once. */
    @PluginMethod
    fun takeBackgroundUpdates(call: PluginCall) {
        scope.launch { call.resolve(JSObject().put("updates", Background.takeUpdates(context))) }
    }

    /** Run one background check now (as the periodic work does): `{ result }`. */
    @PluginMethod
    fun runBackgroundCheck(call: PluginCall) {
        scope.launch {
            try {
                call.resolve(JSObject().put("result", Background.run(context, core)))
            } catch (e: Exception) {
                call.reject(e.message ?: "The check failed")
            }
        }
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
