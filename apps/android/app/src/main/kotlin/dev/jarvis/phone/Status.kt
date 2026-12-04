package dev.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the shell knows, for the screens (the page through the bridge, and the native fallback) and the notification.
 * Written and read on the main thread. The page gets every socket message as it comes ([message]) and this as one
 * `shell` message ([toJson]: every field, every time; docs/android.md, The shell as built).
 */
object Status {
    enum class Connection(val wire: String) { OFF("connecting"), CONNECTING("connecting"), OPEN("connected"), REMOVED("removed") }

    var connection = Connection.OFF
    var awake = false
    var activity = Protocol.Activity.IDLE
    var hearing = ""
    var heard = ""
    var reply = ""
    /** The conversation (the last opened); null: a new one to come. */
    var conversation: Protocol.ConversationInfo? = null
    var messages: List<Protocol.Message> = emptyList()
    /** A question from a tool that asks first, with its id; null when none is waiting. */
    var ask: Pair<String, String>? = null
    /** An i18n key from the server (`warning`, `error`), or the shell's own words; empty when none. */
    var problem = ""
    /** A newer app on Jarvis, for Update. */
    var update: AppVersion? = null
    var ringing: Alert? = null

    /** Something changed: redraw. */
    val observers = LinkedHashSet<() -> Unit>()
    /** Each socket message (JSON text), for the page. */
    val messageObservers = LinkedHashSet<(String) -> Unit>()

    fun changed() = observers.toList().forEach { it() }

    fun message(text: String) = messageObservers.toList().forEach { it(text) }

    /** Jarvis is speaking or thinking: the button pulses. */
    val busy: Boolean get() = activity == Protocol.Activity.THINKING || activity == Protocol.Activity.SPEAKING

    /** The whole state as one message for the page: every field present, always. */
    fun toJson(): String = JSONObject()
        .put("type", "shell")
        .put("connection", connection.wire)
        .put("awake", awake)
        .put("activity", activity.wire)
        .put("hearing", hearing)
        .put("heard", heard)
        .put("reply", reply)
        .put("conversation", conversation?.let { c ->
            JSONObject().put("id", c.id).put("title", c.title).put("messages", JSONArray().apply {
                for (m in messages) {
                    put(JSONObject().put("id", m.id).put("role", m.role).put("text", m.text).put("device", m.device?.let { JSONObject().put("name", it) } ?: JSONObject.NULL))
                }
            })
        } ?: JSONObject.NULL)
        .put("ask", ask?.let { JSONObject().put("id", it.first).put("text", it.second) } ?: JSONObject.NULL)
        .put("problem", problem.ifEmpty { null } ?: JSONObject.NULL)
        .put("update", update?.version ?: JSONObject.NULL)
        .put("version", BuildConfig.VERSION_NAME)
        .put("ringing", ringing?.let { JSONObject().put("id", it.id).put("kind", it.kind.wire).put("title", it.title) } ?: JSONObject.NULL)
        .toString()
}
