package dev.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairingTest {
    @Test
    fun readsThePairingLink() {
        assertEquals(Pairing.Link("jarvis.deda.ca", "123456"), Pairing.parse("jarvis://pair?host=jarvis.deda.ca&code=123456"))
        assertEquals(Pairing.Link("192.168.1.5:6080", "000042"), Pairing.parse("jarvis://pair?code=000042&host=192.168.1.5%3A6080"))
        assertEquals(Pairing.Link("jarvis.deda.ca", "123456"), Pairing.parse("  jarvis://pair?host=Jarvis.Deda.CA&code=123456 "))
    }

    @Test
    fun refusesAnythingElse() {
        assertNull(Pairing.parse("https://pair?host=jarvis.deda.ca&code=123456"))
        assertNull(Pairing.parse("jarvis://other?host=jarvis.deda.ca&code=123456"))
        assertNull(Pairing.parse("jarvis://pair?host=jarvis.deda.ca"))
        assertNull(Pairing.parse("jarvis://pair?host=jarvis.deda.ca&code=12345"))
        assertNull(Pairing.parse("jarvis://pair?host=jarvis.deda.ca&code=abcdef"))
        // Nothing but a host may go into the https:// address.
        assertNull(Pairing.parse("jarvis://pair?host=evil.com%2Fpath&code=123456"))
        assertNull(Pairing.parse("jarvis://pair?host=user%40evil.com&code=123456"))
        assertNull(Pairing.parse("jarvis://pair?host=&code=123456"))
        assertNull(Pairing.parse("not a link"))
    }
}
