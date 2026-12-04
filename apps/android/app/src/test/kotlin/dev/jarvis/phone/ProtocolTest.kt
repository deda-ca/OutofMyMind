package dev.jarvis.phone

import dev.jarvis.phone.Protocol.Incoming
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProtocolTest {
    private fun json(text: String) = JSONObject(text)

    @Test
    fun theSocketSignsInWithTheDeviceToken() {
        assertEquals(listOf("jarvis", "device.abc_DEF-123"), Protocol.protocols("abc_DEF-123"))
    }

    @Test
    fun encodesWhatThePhoneSends() {
        val hello = json(Protocol.hello("2.1.0", 2_001_000))
        assertEquals("hello", hello.getString("type"))
        assertEquals("2.1.0", hello.getString("app"))
        assertEquals(false, hello.getBoolean("gated"))
        assertEquals("button", json(Protocol.mode()).getString("mode"))
        assertEquals("wake", json(Protocol.wake()).getString("type"))
        assertEquals("sleep", json(Protocol.sleep()).getString("type"))
        assertEquals("idle", json(Protocol.playback("idle")).getString("state"))
        assertEquals("new", json(Protocol.newConversation()).getString("type"))
        val answer = json(Protocol.answer("q1", false))
        assertEquals("q1", answer.getString("id"))
        assertEquals("no", answer.getString("answer"))
        val stop = json(Protocol.alertAction("t1", Protocol.AlertAction.SNOOZE))
        assertEquals("alert", stop.getString("type"))
        assertEquals("snooze", stop.getString("action"))
    }

    @Test
    fun readsTheConversationAndTheWords() {
        assertEquals(Incoming.Hearing("what's on"), Protocol.parse("""{"type":"hearing","text":"what's on"}"""))
        assertEquals(Incoming.Heard("what's on today"), Protocol.parse("""{"type":"heard","text":"what's on today","use":"request"}"""))
        assertEquals(Incoming.Reply("Two meetings.", true), Protocol.parse("""{"type":"reply","text":"Two meetings.","done":true}"""))
        assertEquals(
            Incoming.Conversation("c1", "Today", listOf(Protocol.Message("user", "hi"), Protocol.Message("assistant", "Hello."))),
            Protocol.parse("""{"type":"conversation","id":"c1","name":"Today","messages":[{"role":"user","text":"hi"},{"role":"assistant","text":"Hello."}]}"""),
        )
        assertEquals(Incoming.New, Protocol.parse("""{"type":"new"}"""))
    }

    @Test
    fun readsTheStateAndThePlayback() {
        assertEquals(Incoming.State(true, null), Protocol.parse("""{"type":"state","state":"conversation","awake":true,"mode":"button"}"""))
        assertEquals(Incoming.State(null, Protocol.Activity.THINKING), Protocol.parse("""{"type":"state","activity":"thinking"}"""))
        assertEquals(Incoming.Asleep("dismissed"), Protocol.parse("""{"type":"asleep","why":"dismissed"}"""))
        assertEquals(Incoming.Light(Protocol.Activity.SPEAKING), Protocol.parse("""{"type":"light","state":"speaking"}"""))
        assertEquals(Incoming.Say(true), Protocol.parse("""{"type":"say","what":"begin"}"""))
        assertEquals(Incoming.Say(false), Protocol.parse("""{"type":"say","end":true}"""))
        assertEquals(Incoming.Playback("pause"), Protocol.parse("""{"type":"playback","action":"pause"}"""))
        assertEquals(Incoming.Ask("q1", "Send it?"), Protocol.parse("""{"type":"ask","id":"q1","text":"Send it?"}"""))
        assertEquals(Incoming.Problem(true, "api.listen.failed"), Protocol.parse("""{"type":"error","key":"api.listen.failed"}"""))
    }

    @Test
    fun readsTheWelcome() {
        assertEquals(Incoming.Welcome(AppVersion("2.1.0", 2_001_000)), Protocol.parse("""{"type":"welcome","app":{"version":"2.1.0","versionCode":2001000}}"""))
        assertEquals(Incoming.Welcome(null), Protocol.parse("""{"type":"welcome","app":null}"""))
        assertNull(Protocol.appVersion(json("""{"available":false,"version":null,"versionCode":null}""")))
    }

    @Test
    fun readsNotificationsAndAlarms() {
        assertEquals(
            Incoming.Notify(Alert("n1", Alert.Kind.REMINDER, "Pills", "Take your pills", null, true)),
            Protocol.parse("""{"type":"notify","id":"n1","kind":"reminder","title":"Pills","text":"Take your pills","ack":true}"""),
        )
        // A timer rings, and asks to be stopped, unless it says otherwise.
        assertEquals(
            Incoming.Notify(Alert("t1", Alert.Kind.TIMER, "Tea", "", 1_764_833_400_000, true)),
            Protocol.parse("""{"type":"notify","id":"t1","kind":"timer","title":"Tea","at":"2025-12-04T07:30:00Z"}"""),
        )
        assertEquals(Incoming.Finished("t1"), Protocol.parse("""{"type":"finished","id":"t1"}"""))
        assertEquals(
            Incoming.Upcoming(
                listOf(
                    Alert("a1", Alert.Kind.ALARM, "Wake up", "", 1_764_833_400_000, true),
                    Alert("a2", Alert.Kind.TIMER, "Oven", "", 1_764_833_460_000, true),
                ),
            ),
            Protocol.parse("""{"type":"upcoming","alarms":[{"id":"a1","kind":"alarm","title":"Wake up","at":1764833400000},{"id":"a2","kind":"timer","title":"Oven","at":"2025-12-04T07:31:00.000Z"},{"kind":"alarm"}]}"""),
        )
    }

    @Test
    fun anythingElseIsOther() {
        assertEquals(Incoming.Other, Protocol.parse("not json"))
        assertEquals(Incoming.Other, Protocol.parse("""{"type":"speech","on":true}"""))
        assertEquals(Incoming.Other, Protocol.parse("""{"type":"notify"}"""))
        assertEquals(Incoming.Other, Protocol.parse("""{"type":"say","what":"yes"}"""))
    }
}
