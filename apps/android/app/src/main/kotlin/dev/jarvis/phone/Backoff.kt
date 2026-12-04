package dev.jarvis.phone

/**
 * How long the link waits before opening again after a drop: 1 s, 2 s, 5 s, then every 30 s (docs/android.md,
 * The connection). An open socket, or a network change, starts it over.
 */
class Backoff(private val steps: LongArray = longArrayOf(1_000, 2_000, 5_000, 30_000)) {
    private var attempt = 0

    /** The wait before the next try, counting this one. */
    fun next(): Long = steps[minOf(attempt, steps.size - 1)].also { attempt++ }

    fun reset() {
        attempt = 0
    }
}
