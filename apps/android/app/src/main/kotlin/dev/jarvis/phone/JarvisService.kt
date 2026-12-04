package dev.jarvis.phone

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log

/**
 * Jarvis on the phone, with the screen off (docs/android.md, The shell): the foreground service (types microphone and
 * mediaPlayback) with its ongoing notification (the state, Wake / Sleep). Started when the app opens, running until
 * Turn off. It holds the [Link] (open all the time), opens the [Microphone] while awake, plays the replies on the
 * [Player], takes the headset's button ([Buttons]) and feeds [Alerts] from the socket. A wake lock only while awake or
 * playing.
 *
 * It also starts on its own, without the socket, to keep an alarm ringing after Turn off ([keepAlive]).
 */
class JarvisService : Service(), Link.Listener {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var settings: Settings
    private var link: Link? = null
    private var player: Player? = null
    private var microphone: Microphone? = null
    private var buttons: Buttons? = null
    private var calls: Calls? = null
    private var wakeLock: PowerManager.WakeLock? = null
    /** Running Jarvis (not only keeping an alarm ringing). */
    private var running = false
    private var foreground = false
    /** When the last press here changed awake, so an older `state` from the server isn't taken over it. */
    private var pressedAt = 0L
    private var lostWhileAwake = false
    /** When the problem tone last played (elapsed realtime). */
    private var lastProblemTone = 0L
    /** The server says what Jarvis is doing (`state`'s `activity`): then the shell doesn't guess it. */
    private var activityFromServer = false
    /** What the ongoing notification says now. */
    private var shown = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        settings = Settings(this)
        instance = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_RING -> if (!foreground) goForeground(withMicrophone = false)
            ACTION_TOGGLE -> if (running) press(fromScreen = false) else start()
            ACTION_WAKE -> {
                start()
                if (!Status.awake) wake()
            }
            else -> start()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        shutDown()
        if (instance === this) instance = null
        super.onDestroy()
    }

    // ── On and off ──────────────────────────────────────────────────────────

    private fun start() {
        if (running) return
        if (!settings.paired) {
            stopSelf()
            return
        }
        running = true
        settings.on = true
        BootReceiver.clear(this)
        goForeground(withMicrophone = true)
        player = Player(this, ::onPlayback)
        buttons = Buttons(this, object : Buttons.Actions {
            override fun double() = toggle()
            override fun single(): Boolean = headsetSingle()
        })
        calls = Calls(this, mainExecutor) { onCall() }.also { it.start() }
        Alerts.of(this).send = { text -> link?.send(text) == true }
        Status.connection = Status.Connection.CONNECTING
        Status.problem = ""
        Status.changed()
        link = Link(this, settings.host, settings.token, this).also { it.start() }
    }

    /** Turn off: everything stops until the app is opened again. */
    fun turnOff() {
        settings.on = false
        // Ends the session on the server (it closes the socket); otherwise a close is enough.
        link?.send(Protocol.stop())
        shutDown()
        stopForeground(STOP_FOREGROUND_REMOVE)
        foreground = false
        stopSelf()
    }

    private fun shutDown() {
        if (Status.awake) microphone?.close()
        microphone = null
        link?.stop()
        link = null
        player?.close()
        player = null
        buttons?.close()
        buttons = null
        calls?.stop()
        calls = null
        Alerts.of(this).send = null
        releaseWakeLock()
        running = false
        Status.awake = false
        Status.activity = Protocol.Activity.IDLE
        if (Status.connection != Status.Connection.REMOVED) Status.connection = Status.Connection.OFF
        Status.changed()
    }

    private fun goForeground(withMicrophone: Boolean) {
        val mic = withMicrophone && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or (if (mic) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
        createChannel()
        try {
            startForeground(NOTIFICATION_ID, notification(), types)
        } catch (e: Exception) {
            // Android 14+ refuses the microphone type unless the app is on screen.
            Log.w(TAG, "Service: foreground with the microphone refused (${e.message}); without it")
            startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        }
        foreground = true
    }

    // ── Awake and asleep ────────────────────────────────────────────────────

    /** The screen's button, the page's `press`, the notification's Wake / Sleep: stops Jarvis speaking, else wakes or sleeps. */
    fun press(fromScreen: Boolean = true) {
        if (fromScreen && speaking()) {
            interrupt()
            return
        }
        toggle()
    }

    private fun toggle() {
        if (Status.awake) sleep(tellServer = true) else wake()
    }

    private fun wake() {
        if (!running || Status.awake) return
        if (calls?.inCall == true) {
            Log.i(TAG, "Service: not waking during a call")
            return
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Status.problem = "Jarvis needs the microphone: allow it in the app's settings."
            Status.changed()
            return
        }
        pressedAt = SystemClock.elapsedRealtime()
        Status.awake = true
        Chime.play(Chime.Kind.WAKE)
        link?.send(Protocol.wake())
        val mic = Microphone(this, onChunk = { chunk -> link?.sendAudio(chunk) }, onError = { why ->
            main.post {
                Log.w(TAG, "Microphone: $why")
                Status.problem = why
                sleep(tellServer = true)
            }
        })
        try {
            mic.open()
            microphone = mic
        } catch (e: Exception) {
            Status.awake = false
            Status.problem = e.message ?: "The microphone couldn't be opened"
        }
        updateWakeLock()
        changed()
    }

    private fun sleep(tellServer: Boolean) {
        if (!Status.awake) return
        pressedAt = SystemClock.elapsedRealtime()
        Status.awake = false
        Status.hearing = ""
        microphone?.close()
        microphone = null
        link?.dropAudio()
        if (tellServer) link?.send(Protocol.sleep())
        Chime.play(Chime.Kind.SLEEP)
        updateWakeLock()
        changed()
    }

    /** A press while Jarvis speaks: `control` `stop` stops it for good on the server; dropped here at once. */
    private fun interrupt() {
        player?.stop()
        control("stop")
    }

    /** Jarvis speaking: the player playing, or the server saying so. */
    private fun speaking() = player?.state == "playing" || Status.activity == Protocol.Activity.SPEAKING

    /** `stop`, `continue`, `repeat`: the press while Jarvis speaks, and the page's buttons. */
    fun control(action: String) {
        link?.send(Protocol.control(action))
    }

    /** A single press of the headset: stops a ringing alarm, or Jarvis speaking; else it is passed on (false). */
    private fun headsetSingle(): Boolean {
        if (Status.ringing != null) {
            Alerts.of(this).stop()
            return true
        }
        if (speaking()) {
            interrupt()
            return true
        }
        return false
    }

    private fun onCall() {
        if (!Status.awake) return
        Log.i(TAG, "Service: a phone call, so Jarvis sleeps")
        sleep(tellServer = true)
    }

    // ── The page's and the screen's other buttons ───────────────────────────

    fun newConversation() {
        link?.send(Protocol.newConversation())
    }

    /** The page opened: the server answers with `conversation`, which reaches the page as it comes. */
    fun requestConversation() {
        link?.send(Protocol.conversation())
    }

    fun answer(id: String, yes: Boolean) {
        link?.send(Protocol.answer(id, yes))
        if (Status.ask?.first == id) Status.ask = null
        Status.changed()
    }

    // ── The link ────────────────────────────────────────────────────────────

    override fun greeting(): List<String> = listOf(Protocol.hello(BuildConfig.VERSION_NAME)) + settings.takeOutbox()

    override fun onOpen() {
        Status.connection = Status.Connection.OPEN
        activityFromServer = false
        Status.problem = ""
        if (lostWhileAwake && Status.awake) Chime.play(Chime.Kind.BACK)
        lostWhileAwake = false
        player?.let { link?.send(Protocol.playback(it.state)) }
        changed()
        // The welcome says it too; asked here as well, for a server that doesn't.
        val host = settings.host
        Thread {
            val newest = Updater.check(host)
            main.post { if (Versions.isNewer(newest, BuildConfig.VERSION_CODE)) setUpdate(newest) }
        }.start()
    }

    override fun onClosed(removed: Boolean) {
        if (removed) {
            Status.connection = Status.Connection.REMOVED
            Status.problem = "This phone was removed from Jarvis: pair again."
            settings.unpair(removed = true)
            turnOff()
            return
        }
        Status.connection = Status.Connection.CONNECTING
        if (Status.awake && !lostWhileAwake) {
            lostWhileAwake = true
            Chime.play(Chime.Kind.LOST)
        }
        changed()
    }

    override fun onAudio(bytes: ByteArray) {
        player?.audio(bytes)
    }

    override fun onText(text: String) {
        Status.message(text)
        when (val m = Protocol.parse(text)) {
            is Protocol.Incoming.Welcome -> {
                Versions.of(m.appVersion)?.let { if (Versions.isNewer(it, BuildConfig.VERSION_CODE)) setUpdate(it) }
                conversation(m.conversation, m.messages)
                // A new session starts asleep: if the phone is awake (a press while it reconnected), it wakes there too,
                // and then the audio kept meanwhile goes.
                if (Status.awake) link?.send(Protocol.wake())
                link?.startAudio()
            }
            is Protocol.Incoming.State -> {
                m.activity?.let {
                    activityFromServer = true
                    Status.activity = it
                }
                val awake = m.awake
                // A press from elsewhere (the computer) wakes it here; an older state than a press here is skipped.
                if (awake != null && awake != Status.awake && SystemClock.elapsedRealtime() - pressedAt > CATCH_UP_MS) {
                    if (awake) wake() else sleep(tellServer = false)
                }
            }
            is Protocol.Incoming.Asleep -> sleep(tellServer = false)
            is Protocol.Incoming.Hearing -> Status.hearing = m.text
            is Protocol.Incoming.Heard -> {
                Status.problem = ""
                Status.heard = m.text
                Status.hearing = ""
                if (m.use == "request") {
                    Status.reply = ""
                    if (!activityFromServer && Status.activity != Protocol.Activity.SPEAKING) Status.activity = Protocol.Activity.THINKING
                }
            }
            is Protocol.Incoming.Reply -> {
                Status.reply = m.text
                if (!activityFromServer && m.done && Status.activity == Protocol.Activity.THINKING) Status.activity = restingActivity()
            }
            is Protocol.Incoming.Conversation -> conversation(m.conversation, m.messages)
            is Protocol.Incoming.SayBegin -> {
                Log.i(TAG, "Say ${m.seq}: ${m.text}")
                player?.begin()
            }
            is Protocol.Incoming.SayEnd -> player?.end()
            is Protocol.Incoming.Playback -> when (m.action) {
                "pause" -> player?.pause()
                "resume" -> player?.resume()
                "stop" -> player?.stop()
            }
            is Protocol.Incoming.Ask -> Status.ask = m.id to m.text
            is Protocol.Incoming.Answered -> if (Status.ask?.first == m.id) Status.ask = null
            is Protocol.Incoming.Notify -> Alerts.of(this).notify(m.alert)
            is Protocol.Incoming.Finished -> Alerts.of(this).finished(m.id)
            is Protocol.Incoming.Upcoming -> Alerts.of(this).upcoming(m.alarms)
            is Protocol.Incoming.Problem -> {
                Log.w(TAG, "Service: ${if (m.fatal) "error" else "warning"} ${m.key}")
                Status.problem = m.key
                // Heard with the screen off; not more than once in a few seconds, as each phrase can fail the same way.
                val now = SystemClock.elapsedRealtime()
                if (now - lastProblemTone > PROBLEM_TONE_GAP_MS) {
                    lastProblemTone = now
                    Chime.play(Chime.Kind.PROBLEM)
                }
            }
            Protocol.Incoming.Other -> return
        }
        changed()
    }

    private fun conversation(info: Protocol.ConversationInfo?, messages: List<Protocol.Message>) {
        Status.conversation = info
        Status.messages = messages.takeLast(MESSAGES_KEPT)
    }

    /** Not thinking or speaking: listening when awake, else idle. */
    private fun restingActivity() = if (Status.awake) Protocol.Activity.LISTENING else Protocol.Activity.IDLE

    private fun setUpdate(newest: AppVersion?) {
        Status.update = newest
        Status.changed()
    }

    private fun onPlayback(state: String) {
        link?.send(Protocol.playback(state))
        buttons?.playing(state == "playing")
        if (!activityFromServer) {
            if (state == "playing") Status.activity = Protocol.Activity.SPEAKING
            else if (Status.activity == Protocol.Activity.SPEAKING) Status.activity = restingActivity()
        }
        updateWakeLock()
        changed()
    }

    // ── The wake lock and the notification ──────────────────────────────────

    private fun updateWakeLock() {
        if (Status.awake || player?.state == "playing") {
            if (wakeLock == null) {
                wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:awake").apply {
                    setReferenceCounted(false)
                    acquire(WAKE_LOCK_MAX_MS)
                }
            }
        } else {
            releaseWakeLock()
        }
    }

    private fun releaseWakeLock() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    private fun changed() {
        Status.changed()
        // Only when what it says changes: the words heard change many times a second.
        val text = stateText() + Status.awake + running
        if (foreground && text != shown) {
            shown = text
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
        }
    }

    private fun stateText(): String = when {
        !running -> "Ringing"
        Status.connection == Status.Connection.CONNECTING -> if (Status.awake) "Awake, reconnecting…" else "Connecting…"
        Status.activity == Protocol.Activity.SPEAKING -> "Speaking"
        Status.activity == Protocol.Activity.THINKING -> "Thinking"
        Status.awake -> "Listening"
        else -> "Asleep"
    }

    private fun createChannel() {
        val channel = NotificationChannel(CHANNEL, "Jarvis running", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while Jarvis is on, with Wake and Sleep"
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val toggle = PendingIntent.getService(this, 1, Intent(this, JarvisService::class.java).setAction(ACTION_TOGGLE), PendingIntent.FLAG_IMMUTABLE)
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Jarvis")
            .setContentText(stateText())
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
        if (running) builder.addAction(Notification.Action.Builder(null, if (Status.awake) "Sleep" else "Wake", toggle).build())
        return builder.build()
    }

    companion object {
        private const val CHANNEL = "service"
        private const val NOTIFICATION_ID = 1
        private const val ACTION_TOGGLE = "dev.jarvis.phone.TOGGLE"
        private const val ACTION_WAKE = "dev.jarvis.phone.WAKE"
        private const val ACTION_RING = "dev.jarvis.phone.RING"
        /** A state from the server within this long after a press here may be from before it. */
        private const val CATCH_UP_MS = 2_000L
        /** The problem tone plays at most once in this long. */
        private const val PROBLEM_TONE_GAP_MS = 5_000L
        /** A backstop: a wake lock is never held longer than this without being taken again. */
        private const val WAKE_LOCK_MAX_MS = 4 * 60 * 60 * 1000L
        const val MESSAGES_KEPT = 20

        /** The running service, for the screens' buttons (same process, main thread). */
        var instance: JarvisService? = null
            private set

        fun start(context: Context) = context.startForegroundService(Intent(context, JarvisService::class.java))

        /** The headset's assistant gesture: start if needed, and wake. */
        fun wake(context: Context) = context.startForegroundService(Intent(context, JarvisService::class.java).setAction(ACTION_WAKE))

        fun turnOff(context: Context) {
            instance?.turnOff() ?: Settings(context).let { it.on = false }
        }

        /** A ringing alarm keeps the process alive: the service, in the foreground, if it isn't already. */
        fun keepAlive(context: Context) {
            if (instance?.foreground == true) return
            try {
                context.startForegroundService(Intent(context, JarvisService::class.java).setAction(ACTION_RING))
            } catch (e: Exception) {
                Log.w(TAG, "Service: couldn't start for the alarm (${e.message}); it rings without it")
            }
        }

        /** The alarm stopped: a service kept only for it goes. */
        fun ringingEnded(context: Context) {
            val service = instance ?: return
            if (!service.running) {
                service.stopForeground(STOP_FOREGROUND_REMOVE)
                service.foreground = false
                service.stopSelf()
            }
        }
    }
}
