package mail.numori.plugin

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * New-mail notifications, posted on the device (nothing comes from a
 * server). The app decides what they say; a tap opens the app at
 * `mail.numori.app://open?…`, which it turns into the message or inbox.
 * The background check (MailCheckWorker) posts through here too.
 */
internal class Notifier(private val context: Context) {
    fun enabled() = NotificationManagerCompat.from(context).areNotificationsEnabled()

    private fun channel(name: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val existing = manager.getNotificationChannel(CHANNEL)
        if (existing != null && existing.name == name) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = name
            },
        )
    }

    /** False when notifications are off for the app (or the permission is missing). */
    fun show(id: String, title: String, body: String, url: String, group: String?, channelName: String): Boolean {
        if (!enabled()) return false
        channel(channelName)
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return false
        // Explicitly the app's own activity: the scheme is also the sign-in
        // redirect's, and a notification must never be mistaken for one.
        val open = Intent(launch).apply {
            action = Intent.ACTION_VIEW
            data = Uri.parse(url)
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val tap = PendingIntent.getActivity(
            context,
            id.hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.numori_mail_notification)
            .setContentTitle(title)
            .setContentText(body.lineSequence().firstOrNull() ?: "")
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_EMAIL)
            .setAutoCancel(true)
            .setContentIntent(tap)
            .apply { if (group != null) setGroup(group) }
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id, TAG_ID, notification)
        } catch (e: SecurityException) {
            return false
        }
        return true
    }

    private companion object {
        const val CHANNEL = "new-mail"
        const val TAG_ID = 1
    }
}
