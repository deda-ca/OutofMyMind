package dev.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * After a reboot (or an update of the app): the alarms set ahead are set again, and, if Jarvis was on, a
 * "Tap to start Jarvis" notification: Android 14+ lets a microphone service start only from the app on screen.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        Alerts.of(context).restore()
        val settings = Settings(context)
        if (!settings.paired || !settings.on) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Start Jarvis", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        manager.notify(
            ID,
            Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Tap to start Jarvis")
                .setContentText("Jarvis stopped when the phone restarted.")
                .setContentIntent(open)
                .setAutoCancel(true)
                .build(),
        )
    }

    companion object {
        const val CHANNEL = "start"
        const val ID = 2

        fun clear(context: Context) = context.getSystemService(NotificationManager::class.java).cancel(ID)
    }
}
