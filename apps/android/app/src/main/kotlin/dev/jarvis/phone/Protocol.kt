package dev.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject

/**
 * Every message the app sends on the listen socket or reads from it, in this one file, so it can be brought in line
 * with the server in one place. Written from docs/hands-free.md ("The socket", "The socket for devices") and
 * docs/android.md; the server's side for the phone is documented in docs/android.md, "The socket, for the phone".
 *
 * Binary messages: the microphone's audio up (16 kHz mono 16-bit PCM, little-endian, 100 ms each) and the reply's
 * voice down (24 kHz mono 16-bit PCM), between `say` begin and end.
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

    /** The WebSocket close code the server uses when the device was removed. */
    const val CLOSE_REMOVED = 4001

    // ── Sent ────────────────────────────────────────────────────────────────

    /** First, on every open: the shell's version, and that it sends all audio while awake (no gate on the phone). */
    fun hello(app: String, versionCode: Int): String = obj("hello").put("app", app).put("appCode", versionCode).put("gated", false).toString()

    /** The phone works in `button` mode: press to wake, press to sleep. */
    fun mode(): String = obj("mode").put("mode", "button").toString()

    /** A press woke Jarvis. */
    fun wake(): String = obj("wake").toString()

    /** A press put it to sleep. */
    fun sleep(): String = obj("sleep").toString()

    /** What the player is doing: `playing`, `paused` or `idle`. */
    fun playback(state: String): String = obj("playback").put("state", state).toString()

    /** A press while Jarvis speaks: stop what is said and the reply being written, as "stop" does. */
    fun interrupt(): String = obj("interrupt").toString()

    /** Start a new conversation, which becomes the last opened everywhere. */
    fun newConversation(): String = obj("new").toString()

    /** The answer to a tool that asks first: Yes or No. */
    fun answer(id: String, yes: Boolean): String = obj("answer").put("id", id).put("answer", if (yes) "yes" else "no").toString()

    /** ⏹ Stop, 💤 Snooze or ✓ Got it on a notification. */
    fun alertAction(id: String, action: AlertAction): String = obj("alert").put("id", id).put("action", action.wire).toString()

    // ── Received ────────────────────────────────────────────────────────────

    sealed interface Incoming {
        /** The answer to `hello`: the newest app Jarvis has (null if none). */
        data class Welcome(val app: AppVersion?) : Incoming
        /** Awake or asleep, and what Jarvis is doing. */
        data class State(val awake: Boolean?, val activity: Activity?) : Incoming
        /** Gone to sleep on its own: "that's all", the safety timer. */
        data class Asleep(val why: String) : Incoming
        /** What the light would show: `listening`, `thinking`, `speaking`, `idle`. */
        data class Light(val activity: Activity) : Incoming
        data class Hearing(val text: String) : Incoming
        data class Heard(val text: String) : Incoming
        /** The reply as it is written; `done` when it is all there. */
        data class Reply(val text: String, val done: Boolean) : Incoming
        /** The conversation (the last opened): its name and last messages. */
        data class Conversation(val id: String?, val name: String, val messages: List<Message>) : Incoming
        /** A sentence's audio starts (`begin`) or has ended. */
        data class Say(val begin: Boolean) : Incoming
        /** `pause`, `resume`, `stop`, `repeat`. */
        data class Playback(val action: String) : Incoming
        /** A tool asks first: shown with Yes and No. */
        data class Ask(val id: String, val text: String) : Incoming
        /** The question was answered (or dropped): Yes and No go. */
        data class Answered(val id: String) : Incoming
        data object New : Incoming
        data class Notify(val alert: Alert) : Incoming
        data class Finished(val id: String) : Incoming
        data class Upcoming(val alarms: List<Alert>) : Incoming
        /** `warning` (listening goes on) or `error` (it failed): an i18n key, shown as is. */
        data class Problem(val fatal: Boolean, val key: String) : Incoming
        /** Something this shell doesn't act on; the page may. */
        data object Other : Incoming
    }

    enum class Activity(val wire: String) {
        IDLE("idle"), LISTENING("listening"), THINKING("thinking"), SPEAKING("speaking");

        companion object {
            fun of(wire: String?): Activity? = entries.firstOrNull { it.wire == wire }
        }
    }

    enum class AlertAction(val wire: String) { STOP("stop"), SNOOZE("snooze"), ACK("ack") }

    data class Message(val role: String, val text: String)

    /** A text message from the socket; Other when it isn't JSON or isn't known. */
    fun parse(text: String): Incoming {
        val m = try {
            JSONObject(text)
        } catch (_: Exception) {
            return Incoming.Other
        }
        return when (m.optString("type")) {
            "welcome" -> Incoming.Welcome(m.optJSONObject("app")?.let { appVersion(it) })
            "state" -> Incoming.State(
                if (m.has("awake")) m.optBoolean("awake") else null,
                Activity.of(m.optString("activity", m.optString("state"))),
            )
            "asleep" -> Incoming.Asleep(m.optString("why"))
            "light" -> Activity.of(m.optString("state"))?.let { Incoming.Light(it) } ?: Incoming.Other
            "hearing" -> Incoming.Hearing(m.optString("text"))
            "heard" -> Incoming.Heard(m.optString("text"))
            "reply" -> Incoming.Reply(m.optString("text"), m.optBoolean("done"))
            "conversation" -> Incoming.Conversation(
                m.optString("id").ifEmpty { null },
                m.optString("name"),
                messages(m.optJSONArray("messages")),
            )
            "say" -> when {
                m.optString("what") == "begin" || m.has("begin") -> Incoming.Say(true)
                m.optString("what") == "end" || m.has("end") -> Incoming.Say(false)
                else -> Incoming.Other
            }
            "playback" -> m.optString("action").ifEmpty { null }?.let { Incoming.Playback(it) } ?: Incoming.Other
            "ask" -> Incoming.Ask(m.optString("id"), m.optString("text"))
            "answered" -> Incoming.Answered(m.optString("id"))
            "new" -> Incoming.New
            "notify" -> alert(m)?.let { Incoming.Notify(it) } ?: Incoming.Other
            "finished" -> m.optString("id").ifEmpty { null }?.let { Incoming.Finished(it) } ?: Incoming.Other
            "upcoming" -> Incoming.Upcoming(alerts(m.optJSONArray("alarms")))
            "warning" -> Incoming.Problem(false, m.optString("key"))
            "error" -> Incoming.Problem(true, m.optString("key"))
            else -> Incoming.Other
        }
    }

    /** `{ version, versionCode }`, as the welcome and GET /android/version give it; null without a versionCode. */
    fun appVersion(m: JSONObject): AppVersion? {
        val code = m.optInt("versionCode", 0)
        return if (code > 0) AppVersion(m.optString("version"), code) else null
    }

    /** A notification or an alarm set ahead: `{ id, kind, title, text?, at?, ack? }`. */
    fun alert(m: JSONObject): Alert? {
        val id = m.optString("id").ifEmpty { return null }
        val kind = Alert.Kind.of(m.optString("kind")) ?: Alert.Kind.MESSAGE
        val at = m.opt("at")
        val time = when (at) {
            is Number -> at.toLong()
            is String -> parseTime(at)
            else -> null
        }
        return Alert(id, kind, m.optString("title"), m.optString("text"), time, m.optBoolean("ack", kind.rings))
    }

    private fun alerts(list: JSONArray?): List<Alert> =
        (0 until (list?.length() ?: 0)).mapNotNull { i -> list!!.optJSONObject(i)?.let { alert(it) } }

    private fun messages(list: JSONArray?): List<Message> =
        (0 until (list?.length() ?: 0)).mapNotNull { i ->
            list!!.optJSONObject(i)?.let { Message(it.optString("role"), it.optString("text")) }
        }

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

/** One of Jarvis's notifications on the phone. `at` is when an alarm is due (epoch ms), for the ones set ahead. */
data class Alert(val id: String, val kind: Kind, val title: String, val text: String, val at: Long?, val ack: Boolean) {
    enum class Kind(val wire: String, val rings: Boolean) {
        REMINDER("reminder", false), MESSAGE("message", false), TIMER("timer", true), ALARM("alarm", true);

        companion object {
            fun of(wire: String?): Kind? = entries.firstOrNull { it.wire == wire }
        }
    }
}
