package dev.jarvis.phone

import org.json.JSONObject

/**
 * Which timers and alarms have rung, so one rings once (docs/android.md, Notifications): the alarm set ahead on the
 * phone and the server's `notify` for the same id are one alarm, and the server's repeats every minute don't start it
 * again. Pure; saved as JSON by [Alerts].
 */
class AlarmBook {
    enum class Status { RINGING, DONE, SNOOZED }

    private data class Entry(val status: Status, val since: Long, val until: Long = 0)

    private val entries = LinkedHashMap<String, Entry>()

    /** Whether the alarm [id] should ring now: never while it rings, or once stopped; after a snooze, once it ends. */
    fun shouldRing(id: String, now: Long): Boolean {
        val entry = entries[id] ?: return true
        return entry.status == Status.SNOOZED && now >= entry.until - EARLY_MS
    }

    fun ringing(id: String, now: Long) {
        entries[id] = Entry(Status.RINGING, now)
        prune(now)
    }

    /** Stopped (here or elsewhere): it doesn't ring again. */
    fun done(id: String, now: Long) {
        entries[id] = Entry(Status.DONE, now)
        prune(now)
    }

    /** Snoozed until [until]: then it may ring again (the server's notify, or the phone's own alarm). */
    fun snoozed(id: String, now: Long, until: Long) {
        entries[id] = Entry(Status.SNOOZED, now, until)
        prune(now)
    }

    fun status(id: String): Status? = entries[id]?.status

    /** Entries older than two days go: an id isn't reused that late. */
    private fun prune(now: Long) {
        entries.entries.removeAll { now - maxOf(it.value.since, it.value.until) > KEEP_MS }
    }

    fun toJson(): String = JSONObject().apply {
        for ((id, e) in entries) put(id, JSONObject().put("status", e.status.name).put("since", e.since).put("until", e.until))
    }.toString()

    companion object {
        const val KEEP_MS = 2 * 24 * 60 * 60 * 1000L
        /** A snoozed alarm due within this much is let ring (the server's clock and the phone's differ a little). */
        const val EARLY_MS = 30_000L

        fun fromJson(text: String?): AlarmBook = AlarmBook().apply {
            val json = try {
                JSONObject(text ?: return@apply)
            } catch (_: Exception) {
                return@apply
            }
            for (id in json.keys()) {
                val e = json.optJSONObject(id) ?: continue
                val status = Status.entries.firstOrNull { it.name == e.optString("status") } ?: continue
                entries[id] = Entry(status, e.optLong("since"), e.optLong("until"))
            }
        }
    }
}
