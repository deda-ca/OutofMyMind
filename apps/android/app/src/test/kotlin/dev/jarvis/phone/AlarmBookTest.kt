package dev.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlarmBookTest {
    @Test
    fun anAlarmRingsOnce() {
        val book = AlarmBook()
        assertTrue(book.shouldRing("a", 0))
        book.ringing("a", 0)
        // The server's notify for the same alarm, and its repeats every minute: not again.
        assertFalse(book.shouldRing("a", 1_000))
        assertFalse(book.shouldRing("a", 60_000))
        book.done("a", 90_000)
        assertFalse(book.shouldRing("a", 120_000))
        // Another alarm is another matter.
        assertTrue(book.shouldRing("b", 120_000))
    }

    @Test
    fun finishedElsewhereBeforeItRangHereDoesntRing() {
        val book = AlarmBook()
        book.done("a", 0)
        assertFalse(book.shouldRing("a", 10_000))
    }

    @Test
    fun aSnoozedAlarmRingsAgainWhenTheSnoozeEnds() {
        val book = AlarmBook()
        book.ringing("a", 0)
        book.snoozed("a", 10_000, 610_000)
        assertFalse(book.shouldRing("a", 300_000))
        // A little early is allowed: the server's clock and the phone's differ.
        assertTrue(book.shouldRing("a", 610_000 - AlarmBook.EARLY_MS))
        assertTrue(book.shouldRing("a", 610_000))
        book.ringing("a", 610_000)
        assertFalse(book.shouldRing("a", 611_000))
    }

    @Test
    fun oldEntriesAreForgotten() {
        val book = AlarmBook()
        book.done("a", 0)
        book.done("b", AlarmBook.KEEP_MS + 1)
        assertTrue(book.shouldRing("a", AlarmBook.KEEP_MS + 2))
        assertFalse(book.shouldRing("b", AlarmBook.KEEP_MS + 2))
    }

    @Test
    fun keptAsJson() {
        val book = AlarmBook()
        book.ringing("a", 5)
        book.snoozed("b", 6, 100_000)
        book.done("c", 7)
        val again = AlarmBook.fromJson(book.toJson())
        assertEquals(AlarmBook.Status.RINGING, again.status("a"))
        assertEquals(AlarmBook.Status.SNOOZED, again.status("b"))
        assertEquals(AlarmBook.Status.DONE, again.status("c"))
        assertFalse(again.shouldRing("b", 50_000))
        assertTrue(again.shouldRing("b", 100_000))
    }

    @Test
    fun badJsonIsAnEmptyBook() {
        assertTrue(AlarmBook.fromJson("not json").shouldRing("a", 0))
        assertTrue(AlarmBook.fromJson(null).shouldRing("a", 0))
    }
}
