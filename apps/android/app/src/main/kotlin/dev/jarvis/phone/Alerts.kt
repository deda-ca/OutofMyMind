package dev.jarvis.phone

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/** What the protocol feeds the notifications with (docs/android.md, Notifications): `notify`, `finished`, `upcoming`. */
interface AlertSink {
    fun notify(alert: Alert)
    fun finished(id: String)
    fun upcoming(alarms: List<Alert>)
}

/**
 * Jarvis's notifications as Android's (docs/android.md, Notifications):
 *
 * - **Reminders and messages**: a notification with a sound, and ✓ Got it when it asks to be acknowledged.
 * - **Timers and alarms ring**: a full-screen alert over the lock screen ([AlarmActivity]), the alarm sound looping
 *   on the alarm stream with vibration ([Ringer]), ⏹ Stop and 💤 Snooze; a single headset press stops it.
 * - **Set ahead**: the server's list of the next day's timers and alarms becomes exact alarms
 *   (`AlarmManager.setAlarmClock`, which Doze doesn't delay), so they ring with no connection. [AlarmBook] makes the
 *   alarm set here and the server's `notify` for the same id ring once.
 * - Stop, Snooze and Got it go back on the socket, kept until it is open ([Settings.queue]).
 *
 * One per process ([of]): the service, the alarm receiver and the alarm screen share it. Main thread.
 */
class Alerts private constructor(private val context: Context) : AlertSink {
    private val settings = Settings(context)
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val book = AlarmBook.fromJson(settings.alarmBook)
    private val ringer = Ringer(context)

    /** Sends a message on the socket if it is open; set by the service. False: kept for later. */
    var send: ((String) -> Boolean)? = null

    init {
        createChannels(context)
    }

    // ── From the server ─────────────────────────────────────────────────────

    override fun notify(alert: Alert) {
        if (alert.kind.rings) ring(alert) else show(alert)
    }

    /** Stopped or acknowledged elsewhere (Telegram, the computer): quiet here too, without telling the server back. */
    override fun finished(id: String) {
        Log.i(TAG, "Alerts: finished $id")
        book.done(id, now())
        save()
        cancelAlarm(id)
        notifications.cancel(id.hashCode())
        if (Status.ringing?.id == id) quiet()
    }

    override fun upcoming(alarms: List<Alert>) {
        val previous = load()
        val future = alarms.filter { (it.at ?: 0) > now() }
        for (old in previous) if (future.none { it.id == old.id }) cancelAlarm(old.id)
        for (alarm in future) setAlarm(alarm.id, alarm.at!!)
        settings.upcoming = toJson(future)
        Log.i(TAG, "Alerts: ${future.size} alarm(s) set ahead")
    }

    // ── Ringing ─────────────────────────────────────────────────────────────

    /** An alarm set ahead went off ([AlertReceiver]): rings unless it already has (the server's notify came first). */
    fun fire(id: String) {
        val alert = load().firstOrNull { it.id == id } ?: snoozed[id] ?: Alert(id, Alert.Kind.ALARM, "Alarm", "", now(), true)
        ring(alert)
    }

    private fun ring(alert: Alert) {
        if (!book.shouldRing(alert.id, now())) {
            Log.i(TAG, "Alerts: ${alert.id} already rang, not again")
            return
        }
        Status.ringing?.let { if (it.id != alert.id) stopped(it, Protocol.AlertAction.STOP) }
        Log.i(TAG, "Alerts: ringing ${alert.id} (${alert.title})")
        book.ringing(alert.id, now())
        save()
        Status.ringing = alert
        Status.changed()
        ringer.start()
        JarvisService.keepAlive(context)
        val screen = PendingIntent.getActivity(context, 0, Intent(context, AlarmActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = Notification.Builder(context, CHANNEL_ALARMS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(alert.title.ifEmpty { if (alert.kind == Alert.Kind.TIMER) "Timer" else "Alarm" })
            .setContentText(alert.text)
            .setCategory(Notification.CATEGORY_ALARM)
            .setOngoing(true)
            .setFullScreenIntent(screen, true)
            .setContentIntent(screen)
            .addAction(Notification.Action.Builder(null, "⏹ Stop", action(alert.id, AlertReceiver.ACTION_STOP)).build())
            .addAction(Notification.Action.Builder(null, "💤 Snooze", action(alert.id, AlertReceiver.ACTION_SNOOZE)).build())
            .build()
        notifications.notify(alert.id.hashCode(), notification)
    }

    /** ⏹ Stop: on the alarm screen, its notification, or a headset press. */
    fun stop() {
        Status.ringing?.let { stopped(it, Protocol.AlertAction.STOP) }
    }

    /** 💤 Snooze: quiet now; the server rings it again, and the phone does itself after [SNOOZE_MS] if offline. */
    fun snooze() {
        val alert = Status.ringing ?: return
        stopped(alert, Protocol.AlertAction.SNOOZE)
        val until = now() + SNOOZE_MS
        book.snoozed(alert.id, now(), until)
        save()
        snoozed[alert.id] = alert
        setAlarm(alert.id, until)
    }

    /** ✓ Got it on a reminder. */
    fun acknowledge(id: String) {
        notifications.cancel(id.hashCode())
        tell(id, Protocol.AlertAction.ACK)
    }

    /** Stop or Snooze from the notification when this process isn't the one ringing (it was restarted). */
    fun stopById(id: String, action: Protocol.AlertAction) {
        if (Status.ringing?.id == id) {
            if (action == Protocol.AlertAction.SNOOZE) snooze() else stop()
            return
        }
        notifications.cancel(id.hashCode())
        if (action == Protocol.AlertAction.STOP) book.done(id, now()) else book.snoozed(id, now(), now() + SNOOZE_MS)
        save()
        tell(id, action)
    }

    private fun stopped(alert: Alert, action: Protocol.AlertAction) {
        book.done(alert.id, now())
        save()
        quiet()
        notifications.cancel(alert.id.hashCode())
        tell(alert.id, action)
    }

    private fun quiet() {
        ringer.stop()
        Status.ringing = null
        Status.changed()
        JarvisService.ringingEnded(context)
    }

    private fun tell(id: String, action: Protocol.AlertAction) {
        val message = Protocol.alertAction(id, action)
        if (send?.invoke(message) != true) settings.queue(message)
    }

    // ── Reminders and messages ──────────────────────────────────────────────

    private fun show(alert: Alert) {
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val builder = Notification.Builder(context, CHANNEL_REMINDERS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(alert.title.ifEmpty { "Jarvis" })
            .setContentText(alert.text)
            .setStyle(Notification.BigTextStyle().bigText(alert.text))
            .setCategory(if (alert.kind == Alert.Kind.REMINDER) Notification.CATEGORY_REMINDER else Notification.CATEGORY_MESSAGE)
            .setContentIntent(open)
            .setAutoCancel(!alert.ack)
        if (alert.ack) builder.addAction(Notification.Action.Builder(null, "✓ Got it", action(alert.id, AlertReceiver.ACTION_ACK)).build())
        notifications.notify(alert.id.hashCode(), builder.build())
    }

    // ── Alarms set ahead ────────────────────────────────────────────────────

    /** After a reboot: Android forgets alarms set, so they are set again from the last list. */
    fun restore() {
        val list = load()
        upcoming(list)
    }

    private fun setAlarm(id: String, at: Long) {
        val show = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val fire = fireIntent(id)
        try {
            alarms.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), fire)
        } catch (e: SecurityException) {
            // Exact alarms not allowed (Android 12's setting): as close as Android allows.
            Log.w(TAG, "Alerts: exact alarms not allowed; $id may ring late")
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fire)
        }
    }

    private fun cancelAlarm(id: String) = alarms.cancel(fireIntent(id))

    private fun fireIntent(id: String): PendingIntent = PendingIntent.getBroadcast(
        context,
        0,
        Intent(context, AlertReceiver::class.java).setAction(AlertReceiver.ACTION_FIRE).setData(Uri.parse("jarvis-alert:${Uri.encode(id)}")),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun action(id: String, action: String): PendingIntent = PendingIntent.getBroadcast(
        context,
        0,
        Intent(context, AlertReceiver::class.java).setAction(action).setData(Uri.parse("jarvis-alert:${Uri.encode(id)}")),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun load(): List<Alert> = try {
        val list = JSONArray(settings.upcoming ?: "[]")
        (0 until list.length()).mapNotNull { list.optJSONObject(it)?.let { m -> Protocol.alert(m) } }
    } catch (_: Exception) {
        emptyList()
    }

    private fun toJson(list: List<Alert>): String = JSONArray().apply {
        for (a in list) put(JSONObject().put("id", a.id).put("kind", a.kind.wire).put("title", a.title).put("text", a.text).put("at", a.at).put("ack", a.ack))
    }.toString()

    private fun save() {
        settings.alarmBook = book.toJson()
    }

    private val snoozed = HashMap<String, Alert>()

    private fun now() = System.currentTimeMillis()

    companion object {
        const val CHANNEL_ALARMS = "alarms"
        const val CHANNEL_REMINDERS = "reminders"
        /** The phone's own snooze, if the server's doesn't reach it. */
        const val SNOOZE_MS = 10 * 60 * 1000L

        private var instance: Alerts? = null

        fun of(context: Context): Alerts = instance ?: Alerts(context.applicationContext).also { instance = it }

        fun idOf(intent: Intent): String? = intent.data?.schemeSpecificPart

        fun createChannels(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ALARMS, "Timers and alarms", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Rings over the lock screen until stopped"
                    // The sound is the Ringer's, looping on the alarm stream.
                    setSound(null, null)
                    enableVibration(false)
                    setBypassDnd(true)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                },
            )
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_REMINDERS, "Reminders and messages", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Jarvis's reminders and messages"
                },
            )
        }
    }
}
