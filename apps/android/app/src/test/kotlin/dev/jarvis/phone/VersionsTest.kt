package dev.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VersionsTest {
    @Test
    fun versionCodeFromTheVersion() {
        assertEquals(2_000_000, Versions.code("2.0.0"))
        assertEquals(2_001_000, Versions.code("2.1.0"))
        assertEquals(2_001_007, Versions.code("2.1.7"))
        assertEquals(2_012_345, Versions.code("2.12.345"))
        assertEquals(3_000_001, Versions.code("v3.0.1"))
    }

    @Test
    fun laterVersionsHaveHigherCodes() {
        val ordered = listOf("2.0.0", "2.0.1", "2.0.99", "2.0.100", "2.1.0", "2.10.0", "2.99.999", "3.0.0")
        val codes = ordered.map { Versions.code(it)!! }
        assertEquals(codes.sorted(), codes)
        assertEquals(codes.size, codes.toSet().size)
    }

    @Test
    fun notAVersion() {
        assertNull(Versions.code("two"))
        assertNull(Versions.code("2.1"))
        assertNull(Versions.code("2.1000.0"))
    }

    @Test
    fun aVersionNameFromJarvis() {
        assertEquals(AppVersion("2.1.0", 2_001_000), Versions.of("2.1.0"))
        assertNull(Versions.of(null))
        assertNull(Versions.of("latest"))
    }

    @Test
    fun newerOnlyWhenTheCodeIsHigher() {
        assertTrue(Versions.isNewer(AppVersion("2.1.0", 2_001_000), 2_000_000))
        assertFalse(Versions.isNewer(AppVersion("2.0.0", 2_000_000), 2_000_000))
        assertFalse(Versions.isNewer(AppVersion("1.9.0", 1_009_000), 2_000_000))
        assertFalse(Versions.isNewer(null, 2_000_000))
    }
}
