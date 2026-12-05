package mail.numori.plugin

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall

/**
 * The provider's sign-in page in a Custom Tab (the user's browser, with its
 * address bar and saved sessions; never a WebView the app could read), and
 * its redirect back to mail.numori.app:… through [OAuthRedirectActivity].
 *
 * Closing the tab without signing in comes back as the app resuming with no
 * redirect: the call is then rejected as CANCELLED.
 */
internal class OAuthBrowser(private val plugin: MailCorePlugin) {
    private var pending: PluginCall? = null
    private var leftForBrowser = false
    private val main = Handler(Looper.getMainLooper())

    fun authorize(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val scheme = call.getString("callbackScheme") ?: ""
        if (!url.startsWith("https://") || url.length > 8192 || scheme != SCHEME) {
            call.reject("Invalid sign-in request")
            return
        }
        pending?.reject("Another sign-in started", "CANCELLED")
        pending = call
        leftForBrowser = false
        current = this
        if (plugin.isDebuggable()) Log.d(TAG, "open $url")
        main.post {
            try {
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(plugin.activity, Uri.parse(url))
            } catch (e: Exception) {
                finish(null, "No browser is available to sign in")
            }
        }
    }

    fun onPause() {
        if (pending != null) leftForBrowser = true
    }

    /** Back in the app: if no redirect has arrived shortly after, the tab was closed. */
    fun onResume() {
        if (pending == null || !leftForBrowser) return
        main.postDelayed({
            if (pending != null && leftForBrowser) finish(null, null, cancelled = true)
        }, CANCEL_DELAY_MS)
    }

    fun redirected(uri: Uri) {
        if (uri.scheme != SCHEME) return
        finish(uri.toString(), null)
    }

    private fun finish(url: String?, error: String?, cancelled: Boolean = false) {
        val call = pending ?: return
        pending = null
        leftForBrowser = false
        when {
            url != null -> call.resolve(JSObject().put("url", url))
            cancelled -> call.reject("Sign-in was cancelled", "CANCELLED")
            else -> call.reject(error ?: "Sign-in failed")
        }
    }

    companion object {
        const val SCHEME = "mail.numori.app"
        private const val TAG = "NumoriMailOAuth"
        private const val CANCEL_DELAY_MS = 1_000L

        /** The browser waiting for a redirect, if any. */
        @Volatile
        var current: OAuthBrowser? = null
    }
}

/** Receives mail.numori.app:… redirects, hands them over, and returns to the app. */
class OAuthRedirectActivity : android.app.Activity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        intent?.data?.let { OAuthBrowser.current?.redirected(it) }
        // Back to the app's own screen, closing the Custom Tab above it.
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            it.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            startActivity(it)
        }
        finish()
    }
}
