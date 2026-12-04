package dev.jarvis.phone

/**
 * Tells a double press of the headset's button from a single one (docs/android.md, The headset button): two presses
 * within [window] ms are a double press; one press with no second within the window is a single press, known only once
 * the window has passed ([expire]). Pure: the caller gives the time and schedules the [expire] call.
 */
class DoublePress(private val window: Long = WINDOW_MS) {
    sealed interface Result {
        /** The first press: wait for a second, then call [expire] at [deadline]. */
        data class First(val deadline: Long) : Result
        data object Double : Result
        data object Single : Result
    }

    /** When the pending first press was made, or null. */
    private var pending: Long? = null

    fun press(now: Long): Result {
        val first = pending
        return if (first != null && now - first <= window) {
            pending = null
            Result.Double
        } else {
            pending = now
            Result.First(now + window)
        }
    }

    /** Called at (or after) the deadline: Single if the first press is still alone, else null (already a double). */
    fun expire(now: Long): Result? {
        val first = pending ?: return null
        if (now - first < window) return null
        pending = null
        return Result.Single
    }

    /** Forget a pending press (a NEXT, which is a double press of its own). */
    fun clear() {
        pending = null
    }

    companion object {
        const val WINDOW_MS = 400L
    }
}
