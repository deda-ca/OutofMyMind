package dev.jarvis.phone

import dev.jarvis.phone.Protocol.ConversationInfo
import dev.jarvis.phone.Protocol.Incoming
import dev.jarvis.phone.Protocol.Message
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** The messages as docs/android.md, "The socket, for the phone", gives them. */
class ProtocolTest {
    private fun json(text: String) = JSONObject(text)

    @Test
    fun theSocketSignsInWithTheDeviceToken() {
        assertEquals(listOf("jarvis", "device.abc_DEF-123"), Protocol.protocols("abc_DEF-123"))
        assertEquals(4001, Protocol.CLOSE_REMOVED)
    }

    @Test
    fun encodesWhatThePhoneSends() {
        val hello = json(Protocol.hello("2.1.0"))
        assertEquals("hello", hello.getString("type"))
        assertEquals("2.1.0", hello.getString("app"))
        assertEquals(40, json(Protocol.hello("x".repeat(50))).getString("app").length)
        assertEquals("""{"type":"wake"}""", Protocol.wake())
        assertEquals("""{"type":"sleep"}""", Protocol.sleep())
        assertEquals("""{"type":"new"}""", Protocol.newConversation())
        assertEquals("""{"type":"conversation"}""", Protocol.conversation())
        assertEquals("""{"type":"stop"}""", Protocol.stop())
        val control = json(Protocol.control("stop"))
        assertEquals("control", control.getString("type"))
        assertEquals("stop", control.getString("action"))
        assertEquals("idle", json(Protocol.playback("idle")).getString("state"))
        val answer = json(Protocol.answer("call_1", true))
        assertEquals("answer", answer.getString("type"))
        assertEquals("call_1", answer.getString("id"))
        assertEquals(true, answer.getBoolean("yes"))
        assertFalse(json(Protocol.answer("call_1", false)).getBoolean("yes"))
        val alert = json(Protocol.alertAction("t1", Protocol.AlertAction.SNOOZE))
        assertEquals("alert", alert.getString("type"))
        assertEquals("snooze", alert.getString("action"))
    }

    @Test
    fun readsTheWelcome() {
        assertEquals(
            Incoming.Welcome("Pixel 6", false, "2.1.0", ConversationInfo("c1", "Today"), listOf(Message("m1", "user", "hi", "Pixel 6"))),
            Protocol.parse(
                """{"type":"welcome","device":{"id":"d1","name":"Pixel 6"},"mode":"button","awake":false,"appVersion":"2.1.0",""" +
                    """"conversation":{"id":"c1","title":"Today"},"messages":[{"id":"m1","role":"user","text":"hi","device":{"name":"Pixel 6"}}]}""",
            ),
        )
        assertEquals(
            Incoming.Welcome("Pixel 6", false, null, null, emptyList()),
            Protocol.parse("""{"type":"welcome","device":{"id":"d1","name":"Pixel 6"},"mode":"button","awake":false,"appVersion":null,"conversation":null,"messages":[]}"""),
        )
        assertNull(Protocol.appVersion(json("""{"available":false,"version":null,"versionCode":null}""")))
    }

    @Test
    fun readsTheConversationAndTheWords() {
        assertEquals(Incoming.Hearing("what's on"), Protocol.parse("""{"type":"hearing","text":"what's on"}"""))
        assertEquals(
            Incoming.Heard("what's on today", "request"),
            Protocol.parse("""{"type":"heard","text":"what's on today","use":"request","recording":null,"speaker":null}"""),
        )
        assertEquals(Incoming.Reply("c1", "Two meetings.", true), Protocol.parse("""{"type":"reply","conversation":"c1","text":"Two meetings.","done":true}"""))
        assertEquals(
            Incoming.Conversation(ConversationInfo("c1", "Today"), listOf(Message("m1", "user", "hi"), Message("m2", "assistant", "Hello."))),
            Protocol.parse(
                """{"type":"conversation","conversation":{"id":"c1","title":"Today"},"messages":[{"id":"m1","role":"user","text":"hi"},{"id":"m2","role":"assistant","text":"Hello."}]}""",
            ),
        )
        assertEquals(Incoming.Conversation(null, emptyList()), Protocol.parse("""{"type":"conversation","conversation":null,"messages":[]}"""))
    }

    @Test
    fun readsTheStateSpeechAndQuestions() {
        assertEquals(
            Incoming.State(true, Protocol.Activity.THINKING),
            Protocol.parse("""{"type":"state","state":"conversation","nameOnly":false,"followUpEndsAt":null,"mode":"button","awake":true,"key":"F9","activity":"thinking"}"""),
        )
        // A server that doesn't say what Jarvis is doing: the shell guesses.
        assertEquals(Incoming.State(false, null), Protocol.parse("""{"type":"state","awake":false}"""))
        assertEquals(Incoming.Asleep("dismissed"), Protocol.parse("""{"type":"asleep","why":"dismissed"}"""))
        assertEquals(Incoming.SayBegin(3, "Two meetings."), Protocol.parse("""{"type":"say","begin":{"seq":3,"text":"Two meetings."}}"""))
        assertEquals(Incoming.SayEnd(3), Protocol.parse("""{"type":"say","end":{"seq":3}}"""))
        assertEquals(Incoming.Playback("stop"), Protocol.parse("""{"type":"playback","action":"stop"}"""))
        assertEquals(Incoming.Ask("call_1", "Send the mail to Bob"), Protocol.parse("""{"type":"ask","id":"call_1","text":"Send the mail to Bob"}"""))
        assertEquals(Incoming.Answered("call_1", true), Protocol.parse("""{"type":"answered","id":"call_1","yes":true}"""))
        assertEquals(Incoming.Answered("call_1", false), Protocol.parse("""{"type":"answered","id":"call_1","yes":false}"""))
        assertEquals(Incoming.Answered("call_1", null), Protocol.parse("""{"type":"answered","id":"call_1","yes":null}"""))
        assertEquals(Incoming.Problem(false, "api.listen.phraseFailed"), Protocol.parse("""{"type":"warning","key":"api.listen.phraseFailed","params":{}}"""))
        assertEquals(Incoming.Problem(true, "api.listen.failed"), Protocol.parse("""{"type":"error","key":"api.listen.failed","params":{}}"""))
    }

    @Test
    fun readsNotificationsAndAlarms() {
        // A reminder that waits for Got it, without Snooze.
        assertEquals(
            Incoming.Notify(Alert("n:345", Alert.Kind.REMINDER, "Pills", "Take your pills", 1_765_000_800_000, ring = false, ack = true, snooze = null)),
            Protocol.parse("""{"type":"notify","id":"n:345","kind":"reminder","title":"Pills","text":"Take your pills","ring":false,"ack":true,"snooze":null,"at":1765000800000}"""),
        )
        // A timer's run rings, with its own Snooze length.
        assertEquals(
            Incoming.Notify(Alert("s:12:1765000800000", Alert.Kind.TIMER, "⏲ Tea", "", 1_765_000_800_000, ring = true, ack = false, snooze = 300_000)),
            Protocol.parse("""{"type":"notify","id":"s:12:1765000800000","kind":"timer","title":"⏲ Tea","text":"","ring":true,"ack":false,"snooze":300000,"at":1765000800000}"""),
        )
        assertEquals(Incoming.Finished("s:12:1765000800000"), Protocol.parse("""{"type":"finished","id":"s:12:1765000800000"}"""))
        // Set ahead: rings, and offers the phone's own Snooze until its notify says otherwise; one without an id or a time is dropped.
        assertEquals(
            Incoming.Upcoming(
                listOf(
                    Alert("s:7:1765000800000", Alert.Kind.ALARM, "⏰ Wake up", "", 1_765_000_800_000, ring = true, ack = false, snooze = Alert.SNOOZE_FALLBACK_MS),
                    Alert("s:12:1765000860000", Alert.Kind.TIMER, "⏲ Oven", "", 1_765_000_860_000, ring = true, ack = false, snooze = Alert.SNOOZE_FALLBACK_MS),
                ),
            ),
            Protocol.parse(
                """{"type":"upcoming","alarms":[{"id":"s:7:1765000800000","kind":"alarm","title":"⏰ Wake up","at":1765000800000},""" +
                    """{"id":"s:12:1765000860000","kind":"timer","title":"⏲ Oven","at":1765000860000},{"kind":"alarm","at":1},{"id":"s:1:2","kind":"alarm"}]}""",
            ),
        )
        assertEquals(Incoming.Upcoming(emptyList()), Protocol.parse("""{"type":"upcoming","alarms":[]}"""))
        val ack = json(Protocol.alertAction("n:42", Protocol.AlertAction.ACK))
        assertEquals(listOf("alert", "n:42", "ack"), listOf(ack.getString("type"), ack.getString("id"), ack.getString("action")))
    }

    @Test
    fun anythingElseIsOther() {
        assertEquals(Incoming.Other, Protocol.parse("not json"))
        assertEquals(Incoming.Other, Protocol.parse("""{"type":"ready","model":"whisper/base"}"""))
        assertEquals(Incoming.Other, Protocol.parse("""{"type":"speech","on":true}"""))
        assertEquals(Incoming.Other, Protocol.parse("""{"type":"notify"}"""))
        assertEquals(Incoming.Other, Protocol.parse("""{"type":"say","what":"yes"}"""))
    }
}
