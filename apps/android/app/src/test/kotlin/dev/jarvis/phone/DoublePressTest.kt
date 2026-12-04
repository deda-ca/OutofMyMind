package dev.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DoublePressTest {
    @Test
    fun twoPressesWithinTheWindowAreADoublePress() {
        val d = DoublePress(400)
        assertEquals(DoublePress.Result.First(1_400), d.press(1_000))
        assertEquals(DoublePress.Result.Double, d.press(1_350))
        // Nothing left pending: the deadline finds nothing.
        assertNull(d.expire(1_400))
    }

    @Test
    fun aPressAloneIsASingleOnceTheWindowHasPassed() {
        val d = DoublePress(400)
        d.press(1_000)
        assertNull(d.expire(1_399))
        assertEquals(DoublePress.Result.Single, d.expire(1_400))
        assertNull(d.expire(1_500))
    }

    @Test
    fun aSecondPressTooLateStartsAgain() {
        val d = DoublePress(400)
        d.press(1_000)
        assertEquals(DoublePress.Result.First(1_901), d.press(1_501))
        assertEquals(DoublePress.Result.Double, d.press(1_700))
    }

    @Test
    fun exactlyTheWindowStillCounts() {
        val d = DoublePress(400)
        d.press(0)
        assertEquals(DoublePress.Result.Double, d.press(400))
    }

    @Test
    fun threeQuickPressesAreADoubleThenAFirst() {
        val d = DoublePress(400)
        d.press(0)
        assertEquals(DoublePress.Result.Double, d.press(100))
        assertEquals(DoublePress.Result.First(600), d.press(200))
    }

    @Test
    fun clearForgetsThePendingPress() {
        val d = DoublePress(400)
        d.press(0)
        d.clear()
        assertNull(d.expire(500))
        assertEquals(DoublePress.Result.First(500), d.press(100))
    }
}
