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

    /** A notification, or a repeat of one (same id): rung if `ring`, else shown; never again once stopped here. */
    override fun notify(alert: Alert) {
        if (alert.ring) {
            ring(alert)
            return
        }
        if (book.status(alert.id) == AlarmBook.Status.DONE) {
            Log.i(TAG, "Alerts: ${alert.id} already acknowledged here, not shown again")
            return
        }
        show(alert)
    }

    /**
     * Ended anywhere (acknowledged, stopped, snoozed, cancelled, expired): quiet here too, without telling the server
     * back. A snooze made here keeps its own entry: the same id comes back at the snooze's end.
     */
    override fun finished(id: String) {
        Log.i(TAG, "Alerts: finished $id")
        if (book.status(id) != AlarmBook.Status.SNOOZED) book.done(id, now())
        save()
        notifications.cancel(id.hashCode())
        if (Status.ringing?.id == id) quiet()
    }

    /**
     * The timers and alarms of the next day, the whole list each time: each set ahead as an exact alarm, those no longer
     * in it cancelled. One that ended here and is listed again for later (snoozed elsewhere) may ring then.
     */
    override fun upcoming(alarms: List<Alert>) {
        val previous = load()
        val future = alarms.filter { (it.at ?: 0) > now() }
        for (old in previous) if (future.none { it.id == old.id }) cancelAlarm(old.id)
        for (alarm in future) {
            if (book.status(alarm.id) == AlarmBook.Status.DONE) book.snoozed(alarm.id, now(), alarm.at!!)
            setAlarm(alarm.id, alarm.at!!)
        }
        save()
        settings.upcoming = toJson(future)
        Log.i(TAG, "Alerts: ${future.size} alarm(s) set ahead")
    }

    // ── Ringing ─────────────────────────────────────────────────────────────

    /** An alarm set ahead went off ([AlertReceiver]): rings unless it already has (the server's notify came first). */
    fun fire(id: String) {
        val alert = load().firstOrNull { it.id == id } ?: snoozed[id]
            ?: Alert(id, Alert.Kind.ALARM, "Alarm", "", now(), ring = true, ack = false, snooze = Alert.SNOOZE_FALLBACK_MS)
        ring(alert)
    }

    private fun ring(alert: Alert) {
        if (Status.ringing?.id == alert.id) {
            // Its notify while the phone's own alarm rings, or a repeat: the same ringing, with the server's details.
            Status.ringing = alert
            Status.changed()
            notifications.notify(alert.id.hashCode(), ringNotification(alert))
            return
        }
        if (!book.shouldRing(alert.id, now())) {
            Log.i(TAG, "Alerts: ${alert.id} already rang, not again")
            return
        }
        Status.ringing?.let { stopped(it, Protocol.AlertAction.STOP) }
        Log.i(TAG, "Alerts: ringing ${alert.id} (${alert.title})")
        book.ringing(alert.id, now())
        save()
        Status.ringing = alert
        Status.changed()
        ringer.start()
        JarvisService.keepAlive(context)
        notifications.notify(alert.id.hashCode(), ringNotification(alert))
    }

    private fun ringNotification(alert: Alert): Notification {
        val screen = PendingIntent.getActivity(context, 0, Intent(context, AlarmActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = Notification.Builder(context, CHANNEL_ALARMS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(alert.title.ifEmpty { if (alert.kind == Alert.Kind.TIMER) "Timer" else "Alarm" })
            .setContentText(alert.text)
            .setCategory(Notification.CATEGORY_ALARM)
            .setOngoing(true)
            .setFullScreenIntent(screen, true)
            .setContentIntent(screen)
            .addAction(Notification.Action.Builder(null, "⏹ Stop", action(alert.id, AlertReceiver.ACTION_STOP)).build())
        if (alert.snooze != null) builder.addAction(Notification.Action.Builder(null, "💤 Snooze", action(alert.id, AlertReceiver.ACTION_SNOOZE)).build())
        return builder.build()
    }

    /** ⏹ Stop: on the alarm screen, its notification, the page, or a headset press. */
    fun stop() {
        Status.ringing?.let { stopped(it, Protocol.AlertAction.STOP) }
    }

    /**
     * 💤 Snooze (only when it has one): quiet now. The server rings it again under the same id at the snooze's end;
     * the phone sets its own alarm then too, in case it is offline, and the two ring once.
     */
    fun snooze() {
        val alert = Status.ringing ?: return
        val length = alert.snooze ?: return
        val until = now() + length
        quiet()
        notifications.cancel(alert.id.hashCode())
        book.snoozed(alert.id, now(), until)
        save()
        snoozed[alert.id] = alert
        setAlarm(alert.id, until)
        tell(alert.id, Protocol.AlertAction.SNOOZE)
    }

    /** ✓ Got it on a reminder or message. */
    fun acknowledge(id: String) {
        notifications.cancel(id.hashCode())
        book.done(id, now())
        save()
        tell(id, Protocol.AlertAction.ACK)
    }

    /** Stop, Snooze or Got it by id: the notification's buttons, the page; the ringing one if it is that id. */
    fun act(id: String, action: Protocol.AlertAction) {
        if (Status.ringing?.id == id) {
            if (action == Protocol.AlertAction.SNOOZE) snooze() else stop()
            return
        }
        when (action) {
            Protocol.AlertAction.ACK -> acknowledge(id)
            Protocol.AlertAction.STOP -> {
                notifications.cancel(id.hashCode())
                book.done(id, now())
                save()
                tell(id, action)
            }
            Protocol.AlertAction.SNOOZE -> {
                // Not ringing in this process (restarted): the server's own snooze length applies.
                notifications.cancel(id.hashCode())
                book.snoozed(id, now(), now() + Alert.SNOOZE_FALLBACK_MS)
                save()
                tell(id, action)
            }
        }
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
        upcoming(load())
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
        (0 until list.length()).mapNotNull { list.optJSONObject(it)?.let { m -> Protocol.upcomingAlarm(m) } }
    } catch (_: Exception) {
        emptyList()
    }

    private fun toJson(list: List<Alert>): String = JSONArray().apply {
        for (a in list) put(JSONObject().put("id", a.id).put("kind", a.kind.wire).put("title", a.title).put("text", a.text).put("at", a.at))
    }.toString()

    private fun save() {
        settings.alarmBook = book.toJson()
    }

    private val snoozed = HashMap<String, Alert>()

    private fun now() = System.currentTimeMillis()

    companion object {
        const val CHANNEL_ALARMS = "alarms"
        const val CHANNEL_REMINDERS = "reminders"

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
