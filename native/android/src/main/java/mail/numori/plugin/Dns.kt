package mail.numori.plugin

import android.net.DnsResolver
import android.os.Build
import android.os.CancellationSignal
import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * SRV and MX lookups through the system resolver (so Private DNS and the
 * network's own resolver apply), for account discovery. The app parses the
 * answer (app/mail/setup/dnsMessage.js).
 */
internal class Dns(private val scope: CoroutineScope) {
    private val executor = Executors.newSingleThreadExecutor()

    /** Calls [done] exactly once: with the base64 answer, or null. */
    fun query(name: String, type: Int, done: (String?) -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            done(null)
            return
        }
        val answered = AtomicBoolean(false)
        val finish = { message: String? -> if (answered.compareAndSet(false, true)) done(message) }
        val cancel = CancellationSignal()
        DnsResolver.getInstance().rawQuery(
            null,
            name,
            DnsResolver.CLASS_IN,
            type,
            DnsResolver.FLAG_EMPTY,
            executor,
            cancel,
            object : DnsResolver.Callback<ByteArray> {
                override fun onAnswer(answer: ByteArray, rcode: Int) {
                    finish(if (rcode == 0) Base64.encodeToString(answer, Base64.NO_WRAP) else null)
                }

                override fun onError(error: DnsResolver.DnsException) = finish(null)
            },
        )
        scope.launch {
            delay(TIMEOUT_MS)
            if (!answered.get()) {
                cancel.cancel()
                finish(null)
            }
        }
    }

    companion object {
        const val TIMEOUT_MS = 4_000L
        val TYPES = mapOf("SRV" to 33, "MX" to 15)

        fun validName(name: String) =
            name.isNotEmpty() && name.length <= 253 && name.all { it.isLetterOrDigit() && it.code < 128 || it in "._-" }
    }
}
