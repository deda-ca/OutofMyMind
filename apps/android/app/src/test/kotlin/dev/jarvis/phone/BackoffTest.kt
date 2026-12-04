package dev.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class BackoffTest {
    @Test
    fun waitsOneTwoFiveThenEveryThirtySeconds() {
        val b = Backoff()
        assertEquals(listOf(1_000L, 2_000L, 5_000L, 30_000L, 30_000L, 30_000L), List(6) { b.next() })
    }

    @Test
    fun resetStartsOver() {
        val b = Backoff()
        repeat(5) { b.next() }
        b.reset()
        assertEquals(1_000L, b.next())
        assertEquals(2_000L, b.next())
    }
}
