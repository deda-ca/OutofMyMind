package dev.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the shell knows, for the screens (the page through the bridge, and the native fallback) and the notification.
 * Written and read on the main thread. The page gets every socket message as it comes ([onMessage]) and, when it
 * asks (`state?`), this as one `shell` message.
 */
object Status {
    enum class Connection { OFF, CONNECTING, OPEN, REMOVED }

    var connection = Connection.OFF
    var awake = false
    var activity = Protocol.Activity.IDLE
    var hearing = ""
    var heard = ""
    var reply = ""
    var conversationName = ""
    var messages: List<Protocol.Message> = emptyList()
    /** A question from a tool that asks first, with its id; null when none is waiting. */
    var ask: Pair<String, String>? = null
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

    /** The whole state as one message for the page (`{ type: 'shell', … }`). */
    fun toJson(): String = JSONObject()
        .put("type", "shell")
        .put("connection", connection.name.lowercase())
        .put("awake", awake)
        .put("activity", activity.wire)
        .put("hearing", hearing)
        .put("heard", heard)
        .put("reply", reply)
        .put("conversation", JSONObject().put("name", conversationName).put("messages", JSONArray().apply {
            for (m in messages) put(JSONObject().put("role", m.role).put("text", m.text))
        }))
        .put("ask", ask?.let { JSONObject().put("id", it.first).put("text", it.second) } ?: JSONObject.NULL)
        .put("problem", problem)
        .put("update", update?.let { JSONObject().put("version", it.version).put("versionCode", it.versionCode) } ?: JSONObject.NULL)
        .put("version", BuildConfig.VERSION_NAME)
        .put("ringing", ringing?.let { JSONObject().put("id", it.id).put("title", it.title).put("kind", it.kind.wire) } ?: JSONObject.NULL)
        .toString()
}
