package dev.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject

/**
 * Every message the app sends on the listen socket or reads from it, in this one file, so it can be brought in line
 * with the server in one place. The contract is docs/android.md, "The socket, for the phone" (and `DeviceClientMessage`,
 * `DeviceMessageFromServer` in apps/api), with the notifications in "Notifications on the socket".
 *
 * Binary messages: the microphone's audio up (16 kHz mono 16-bit PCM, little-endian, 100 ms each, only while awake)
 * and the reply's voice down (24 kHz mono 16-bit PCM, 100 ms each), between `say` begin and end.
 */
object Protocol {
    /** The socket's path on Jarvis's host. */
    const val LISTEN_PATH = "/api/v1/assistant/listen"
    const val PAIR_PATH = "/api/v1/ai/device/pair"
    const val VERSION_PATH = "/api/v1/android/version"
    const val APK_PATH = "/api/v1/android/app.apk"
    /** The page the WebView loads. */
    const val PAGE_PATH = "/android"

    /** The microphone's audio. */
    const val MIC_RATE = 16_000
    /** Audio per binary message, in ms. */
    const val MIC_CHUNK_MS = 100
    /** The reply's voice. */
    const val SPEECH_RATE = 24_000

    /** The socket's protocol list: the device token signs in. */
    fun protocols(token: String): List<String> = listOf("jarvis", "device.$token")

    /** The server closes with this when the device was removed: stop, and pair again. (1000: reconnect.) */
    const val CLOSE_REMOVED = 4001

    // ── Sent ────────────────────────────────────────────────────────────────

    /** First, on every connect: the shell's version (versionName). Answered with `welcome`. */
    fun hello(app: String): String = obj("hello").put("app", app.take(40)).toString()

    /** A press woke Jarvis (asleep); also after `welcome` when the phone was awake, since a new session starts asleep. */
    fun wake(): String = obj("wake").toString()

    /** A press put it to sleep (awake, Jarvis not speaking). */
    fun sleep(): String = obj("sleep").toString()

    /** `stop` (a press while Jarvis speaks), `continue`, `repeat`: as the phrases are. */
    fun control(action: String): String = obj("control").put("action", action).toString()

    /** What the player is doing: `playing`, `paused` or `idle`. */
    fun playback(state: String): String = obj("playback").put("state", state).toString()

    /** Start a new conversation, which becomes the last opened everywhere. */
    fun newConversation(): String = obj("new").toString()

    /** The answer to `ask`: Yes or No. */
    fun answer(id: String, yes: Boolean): String = obj("answer").put("id", id).put("yes", yes).toString()

    /** Asks for the conversation now (the page opened): answered with `conversation`. */
    fun conversation(): String = obj("conversation").toString()

    /** Turn off: the server ends the session and closes the socket. */
    fun stop(): String = obj("stop").toString()

    /** ⏹ Stop, 💤 Snooze or ✓ Got it on a notification (`s:…` or `n:…` id); kept while offline, sent after `hello`. */
    fun alertAction(id: String, action: AlertAction): String = obj("alert").put("id", id).put("action", action.wire).toString()

    // ── Received ────────────────────────────────────────────────────────────

    sealed interface Incoming {
        /** The answer to `hello`: the device's name, awake (false on a new session), the newest APK's version name. */
        data class Welcome(val name: String, val awake: Boolean, val appVersion: String?, val conversation: ConversationInfo?, val messages: List<Message>) : Incoming
        /** Awake or asleep, and what Jarvis is doing (null from a server that doesn't say). */
        data class State(val awake: Boolean?, val activity: Activity?) : Incoming
        /** Gone to sleep: `pressed`, `dismissed` ("that's all"), `timer`. */
        data class Asleep(val why: String) : Incoming
        data class Hearing(val text: String) : Incoming
        /** A phrase ended: its words, and what it was (`request`, `command`, `context`, `ignored`). */
        data class Heard(val text: String, val use: String) : Incoming
        /** The reply as it is written: all the text so far; `done` when it has ended. */
        data class Reply(val conversation: String, val text: String, val done: Boolean) : Incoming
        /** The conversation (the last opened; null: a new one to come) and its last messages. */
        data class Conversation(val conversation: ConversationInfo?, val messages: List<Message>) : Incoming
        /** A sentence's speech starts: binary follows. */
        data class SayBegin(val seq: Int, val text: String) : Incoming
        /** That sentence has all been sent. */
        data class SayEnd(val seq: Int) : Incoming
        /** `pause`, `resume`, `stop` (drop everything buffered). */
        data class Playback(val action: String) : Incoming
        /** A tool asks first: shown with Yes and No. */
        data class Ask(val id: String, val text: String) : Incoming
        /** The question is settled: yes, no, or null (not answered, or the reply stopped). */
        data class Answered(val id: String, val yes: Boolean?) : Incoming
        data class Notify(val alert: Alert) : Incoming
        data class Finished(val id: String) : Incoming
        data class Upcoming(val alarms: List<Alert>) : Incoming
        /** `warning` (listening goes on) or `error` (it failed; the socket closes): an i18n key, shown as is. */
        data class Problem(val fatal: Boolean, val key: String) : Incoming
        /** Something this shell doesn't act on (`ready`, `speech`, …); the page may. */
        data object Other : Incoming
    }

    /** What the shell shows: idle, listening, thinking (a request is being answered), speaking. */
    enum class Activity(val wire: String) {
        IDLE("idle"), LISTENING("listening"), THINKING("thinking"), SPEAKING("speaking");

        companion object {
            fun of(wire: String?): Activity? = entries.firstOrNull { it.wire == wire }
        }
    }

    enum class AlertAction(val wire: String) { STOP("stop"), SNOOZE("snooze"), ACK("ack") }

    data class ConversationInfo(val id: String, val title: String)

    /** A message of the conversation; `device` is the phone it was said on, when the data has it. */
    data class Message(val id: String, val role: String, val text: String, val device: String? = null)

    /** A text message from the socket; Other when it isn't JSON or isn't known. */
    fun parse(text: String): Incoming {
        val m = try {
            JSONObject(text)
        } catch (_: Exception) {
            return Incoming.Other
        }
        return when (m.optString("type")) {
            "welcome" -> Incoming.Welcome(
                m.optJSONObject("device")?.optString("name").orEmpty(),
                m.optBoolean("awake"),
                string(m, "appVersion"),
                conversationInfo(m.optJSONObject("conversation")),
                messages(m.optJSONArray("messages")),
            )
            "state" -> Incoming.State(if (m.has("awake")) m.optBoolean("awake") else null, Activity.of(m.optString("activity")))
            "asleep" -> Incoming.Asleep(m.optString("why"))
            "hearing" -> Incoming.Hearing(m.optString("text"))
            "heard" -> Incoming.Heard(m.optString("text"), m.optString("use"))
            "reply" -> Incoming.Reply(m.optString("conversation"), m.optString("text"), m.optBoolean("done"))
            "conversation" -> Incoming.Conversation(conversationInfo(m.optJSONObject("conversation")), messages(m.optJSONArray("messages")))
            "say" -> {
                val begin = m.optJSONObject("begin")
                val end = m.optJSONObject("end")
                when {
                    begin != null -> Incoming.SayBegin(begin.optInt("seq"), begin.optString("text"))
                    end != null -> Incoming.SayEnd(end.optInt("seq"))
                    else -> Incoming.Other
                }
            }
            "playback" -> m.optString("action").ifEmpty { null }?.let { Incoming.Playback(it) } ?: Incoming.Other
            "ask" -> Incoming.Ask(m.optString("id"), m.optString("text"))
            "answered" -> Incoming.Answered(m.optString("id"), if (m.isNull("yes")) null else m.optBoolean("yes"))
            "notify" -> notification(m)?.let { Incoming.Notify(it) } ?: Incoming.Other
            "finished" -> m.optString("id").ifEmpty { null }?.let { Incoming.Finished(it) } ?: Incoming.Other
            "upcoming" -> Incoming.Upcoming(alerts(m.optJSONArray("alarms")))
            "warning" -> Incoming.Problem(false, m.optString("key"))
            "error" -> Incoming.Problem(true, m.optString("key"))
            else -> Incoming.Other
        }
    }

    /** `{ available, version, versionCode }` from GET /android/version; null without a versionCode. */
    fun appVersion(m: JSONObject): AppVersion? {
        val code = m.optInt("versionCode", 0)
        return if (code > 0) AppVersion(m.optString("version"), code) else null
    }

    /**
     * `notify`: `{ id, kind, title, text, ring, ack, snooze, at }`. `ring`: ring it until stopped; `ack`: it waits for
     * ✓ Got it; `snooze`: 💤 Snooze's length in ms, null for no Snooze; `at`: epoch ms.
     */
    fun notification(m: JSONObject): Alert? {
        val id = m.optString("id").ifEmpty { return null }
        val kind = Alert.Kind.of(m.optString("kind")) ?: Alert.Kind.MESSAGE
        val snooze = if (m.isNull("snooze")) null else m.optLong("snooze").takeIf { it > 0 }
        return Alert(id, kind, m.optString("title"), m.optString("text"), time(m), m.optBoolean("ring"), m.optBoolean("ack"), snooze)
    }

    /**
     * One of `upcoming`'s alarms: `{ id, kind, title, at }`, a timer or alarm to ring at `at`. Its Snooze isn't known
     * until its `notify`, so it is offered with the phone's own length ([Alert.SNOOZE_FALLBACK_MS]).
     */
    fun upcomingAlarm(m: JSONObject): Alert? {
        val id = m.optString("id").ifEmpty { return null }
        val at = time(m) ?: return null
        val kind = Alert.Kind.of(m.optString("kind")) ?: Alert.Kind.ALARM
        return Alert(id, kind, m.optString("title"), "", at, ring = true, ack = false, snooze = Alert.SNOOZE_FALLBACK_MS)
    }

    private fun alerts(list: JSONArray?): List<Alert> =
        (0 until (list?.length() ?: 0)).mapNotNull { i -> list!!.optJSONObject(i)?.let { upcomingAlarm(it) } }

    /** `at` as epoch ms (or an ISO time, to be lenient); null without one. */
    private fun time(m: JSONObject): Long? = when (val at = m.opt("at")) {
        is Number -> at.toLong()
        is String -> parseTime(at)
        else -> null
    }

    private fun conversationInfo(m: JSONObject?): ConversationInfo? =
        m?.optString("id")?.ifEmpty { null }?.let { ConversationInfo(it, m.optString("title")) }

    private fun messages(list: JSONArray?): List<Message> =
        (0 until (list?.length() ?: 0)).mapNotNull { i ->
            list!!.optJSONObject(i)?.let {
                val device = it.optJSONObject("device")?.optString("name")?.ifEmpty { null }
                Message(it.optString("id"), it.optString("role"), it.optString("text"), device)
            }
        }

    /** A string field; null when missing, null or empty. */
    private fun string(m: JSONObject, key: String): String? = if (m.isNull(key)) null else m.optString(key).ifEmpty { null }

    /** An ISO-8601 time ("2026-12-04T07:30:00.000Z") as epoch ms; null if it isn't one. */
    fun parseTime(text: String): Long? = try {
        java.time.Instant.parse(text).toEpochMilli()
    } catch (_: Exception) {
        null
    }

    private fun obj(type: String) = JSONObject().put("type", type)
}

/** A version of the app: what Android compares is the versionCode. */
data class AppVersion(val version: String, val versionCode: Int)

/**
 * One of Jarvis's notifications on the phone, by its id (`s:<schedule>:<due>` or `n:<notification>`, kept opaque).
 * `at`: when it was due or sent (epoch ms); `ring`: a timer or alarm ringing until stopped; `ack`: it waits for ✓ Got
 * it; `snooze`: 💤 Snooze's length in ms, null for no Snooze.
 */
data class Alert(
    val id: String,
    val kind: Kind,
    val title: String,
    val text: String,
    val at: Long?,
    val ring: Boolean,
    val ack: Boolean,
    val snooze: Long?,
) {
    enum class Kind(val wire: String) {
        REMINDER("reminder"), MESSAGE("message"), TIMER("timer"), ALARM("alarm");

        companion object {
            fun of(wire: String?): Kind? = entries.firstOrNull { it.wire == wire }
        }
    }

    companion object {
        /** Snooze for an alarm rung from `upcoming` before its `notify` said its own length. */
        const val SNOOZE_FALLBACK_MS = 10 * 60 * 1000L
    }
}
