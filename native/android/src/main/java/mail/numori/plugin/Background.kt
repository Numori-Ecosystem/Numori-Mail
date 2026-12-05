package mail.numori.plugin

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import mail.numori.core.MailCore
import mail.numori.core.MailEvents
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Checking for new mail while the app is not open: every 15 minutes or so,
 * when there is a network (Android decides exactly when), the Rust core
 * signs in to each IMAP inbox in the app's snapshot and reports what is new
 * (mail-core/src/background.rs); this posts the notifications.
 *
 * Files (SecureStore, encrypted):
 *   snapshot  what to check, written by the app (setBackgroundChecks)
 *   claims    message keys already announced, by the app or by this
 *   updates   what the app should learn: refresh tokens a provider rotated
 */
internal object Background {
    private const val SNAPSHOT = "snapshot"
    private const val CLAIMS = "claims"
    private const val UPDATES = "updates"
    private const val WORK = "numori-mail-check"
    private const val REMEMBER = 500
    private const val TAG = "NumoriMailCheck"
    private val lock = Any()

    private val silent = object : MailEvents {
        override fun onEvent(payload: String) {}
    }

    /** Store the app's snapshot (null: nothing to check) and schedule, or stop, the work. */
    fun setSnapshot(context: Context, core: MailCore, snapshot: String?) {
        val store = SecureStore(context)
        val work = WorkManager.getInstance(context)
        if (snapshot == null) {
            synchronized(lock) { store.delete(SNAPSHOT) }
            work.cancelUniqueWork(WORK)
            return
        }
        synchronized(lock) {
            val merged = core.backgroundMerge(store.read(SNAPSHOT) ?: "{}", snapshot)
            store.write(SNAPSHOT, merged)
        }
        val request = PeriodicWorkRequestBuilder<MailCheckWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        work.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    /** Of these keys, the ones nobody announced yet; they are now claimed. */
    fun claim(context: Context, keys: List<String>): List<String> =
        synchronized(lock) {
            val store = SecureStore(context)
            val claimed = store.read(CLAIMS)?.let { JSONArray(it) } ?: JSONArray()
            val known = (0 until claimed.length()).map { claimed.getString(it) }.toMutableList()
            val fresh = keys.filter { it !in known }.distinct()
            known.addAll(fresh)
            store.write(CLAIMS, JSONArray(known.takeLast(REMEMBER)).toString())
            fresh
        }

    /** What the app should learn (`{ credentials: [{ accountId, auth }] }`), once. */
    fun takeUpdates(context: Context): String =
        synchronized(lock) {
            val store = SecureStore(context)
            val updates = store.read(UPDATES) ?: """{"credentials":[]}"""
            store.delete(UPDATES)
            updates
        }

    private fun addCredentials(store: SecureStore, list: JSONArray) {
        if (list.length() == 0) return
        val updates = store.read(UPDATES)?.let { JSONObject(it) } ?: JSONObject().put("credentials", JSONArray())
        val credentials = updates.getJSONArray("credentials")
        for (i in 0 until list.length()) {
            val item = list.getJSONObject(i)
            // The newest token for an account replaces an older one.
            for (j in credentials.length() - 1 downTo 0) {
                if (credentials.getJSONObject(j).optString("accountId") == item.optString("accountId")) credentials.remove(j)
            }
            credentials.put(item)
        }
        store.write(UPDATES, updates.toString())
    }

    /** One check of every account. Returns the core's result (for the app's "check now"). */
    suspend fun run(context: Context, core: MailCore? = null): String {
        val store = SecureStore(context)
        val snapshot = synchronized(lock) { store.read(SNAPSHOT) }
        if (snapshot == null) {
            Log.i(TAG, "check: nothing to check")
            return """{"notifications":[],"errors":[]}"""
        }
        val owned = core ?: MailCore(silent)
        try {
            return finish(context, store, owned, JSONObject(owned.backgroundRun(snapshot)))
        } finally {
            if (core == null) owned.close()
        }
    }

    private fun finish(context: Context, store: SecureStore, core: MailCore, result: JSONObject): String {
        val updated = result.optJSONObject("snapshot")
        synchronized(lock) {
            // The app may have written a new snapshot meanwhile: merge, keeping
            // the inbox positions this check reached.
            if (updated != null) store.write(SNAPSHOT, core.backgroundMergeSafe(store.read(SNAPSHOT), updated.toString()))
            addCredentials(store, result.optJSONObject("updates")?.optJSONArray("credentials") ?: JSONArray())
        }
        val channel = updated?.optJSONObject("strings")?.optString("channel")?.ifEmpty { null } ?: "New mail"
        val notifier = Notifier(context)
        val notifications = result.optJSONArray("notifications") ?: JSONArray()
        // Counts and error codes only: never addresses, subjects or settings.
        val errors = result.optJSONArray("errors") ?: JSONArray()
        Log.i(TAG, "check: ${notifications.length()} to tell, ${errors.length()} accounts failed " +
            (0 until errors.length()).joinToString(",") { errors.optJSONObject(it)?.optString("code") ?: "?" })
        for (i in 0 until notifications.length()) {
            val n = notifications.getJSONObject(i)
            val keys = n.optJSONArray("keys")?.let { k -> (0 until k.length()).map { k.getString(it) } } ?: emptyList()
            if (keys.isNotEmpty() && claim(context, keys).isEmpty()) continue
            notifier.show(n.getString("id"), n.getString("title"), n.optString("body"), n.getString("url"), n.optString("accountId"), channel)
        }
        return result.toString()
    }

    /** backgroundMerge on a core that may already be closed: merging needs no connection. */
    private fun MailCore.backgroundMergeSafe(current: String?, updated: String): String =
        try {
            backgroundMerge(updated, current ?: updated)
        } catch (e: Exception) {
            updated
        }
}

/** The periodic work: one background check. */
class MailCheckWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result =
        try {
            Background.run(applicationContext)
            Result.success()
        } catch (e: Exception) {
            Result.retry()
        }
}
