package dev.jarvis.phone

import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent

/**
 * The headset's button (docs/android.md, The headset button), through a `MediaSession`: Android gives a press to the
 * app that played sound last, so after Jarvis has spoken or chimed the button is Jarvis's.
 *
 * - A press is any of PLAY_PAUSE, PLAY, PAUSE and HEADSETHOOK (headsets differ); a NEXT is a double press of its own
 *   (some headsets turn a double press into "next" themselves).
 * - **Double press** (two within 400 ms): [Actions.double], which wakes or sleeps.
 * - **Single press**: [Actions.single] acts at once when it can (stops Jarvis speaking, stops a ringing alarm);
 *   otherwise, once 400 ms have passed with no second press, it is **passed on**: Jarvis's session steps aside and
 *   the press is sent again, so Android gives it to the music app (or, with none playing, starts the last one). That is
 *   as far as Android lets an app pass a press on; Jarvis's session comes back a second later.
 *
 * Every key event received is logged (`adb logcat -s Jarvis`), to see what a headset sends.
 */
class Buttons(context: Context, private val actions: Actions) {
    interface Actions {
        fun double()

        /** A first press: true if it did something now (so it isn't passed on). */
        fun single(): Boolean
    }

    private val audio = context.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val detector = DoublePress()
    private var handled = false
    private var pendingKey = KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
    private val session = MediaSession(context, "Jarvis")
    private val expireTask = Runnable { expire() }

    init {
        session.setCallback(object : MediaSession.Callback() {
            override fun onMediaButtonEvent(intent: Intent): Boolean {
                @Suppress("DEPRECATION")
                val event = intent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT) ?: return false
                return key(event)
            }
        }, main)
        playing(false)
        session.isActive = true
    }

    /** Tells Android whether Jarvis is playing (it speaks), which keeps the button Jarvis's. */
    fun playing(on: Boolean) {
        val state = if (on) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT)
                .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                .build(),
        )
    }

    fun close() {
        main.removeCallbacksAndMessages(null)
        session.isActive = false
        session.release()
    }

    private fun key(event: KeyEvent): Boolean {
        Log.i(TAG, "Buttons: key ${KeyEvent.keyCodeToString(event.keyCode)} ${if (event.action == KeyEvent.ACTION_DOWN) "down" else "up"} repeat ${event.repeatCount}")
        if (event.keyCode !in PRESSES && event.keyCode != KeyEvent.KEYCODE_MEDIA_NEXT) return false
        if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount > 0) return true
        val now = SystemClock.uptimeMillis()
        if (event.keyCode == KeyEvent.KEYCODE_MEDIA_NEXT) {
            detector.clear()
            main.removeCallbacks(expireTask)
            actions.double()
            return true
        }
        when (val result = detector.press(now)) {
            is DoublePress.Result.First -> {
                pendingKey = event.keyCode
                handled = actions.single()
                main.postAtTime(expireTask, result.deadline)
            }
            DoublePress.Result.Double -> {
                main.removeCallbacks(expireTask)
                actions.double()
            }
            DoublePress.Result.Single -> {}
        }
        return true
    }

    private fun expire() {
        if (detector.expire(SystemClock.uptimeMillis()) != DoublePress.Result.Single || handled) return
        passOn(pendingKey)
    }

    /** Steps aside and sends the press again, for the music app. */
    private fun passOn(keyCode: Int) {
        Log.i(TAG, "Buttons: single press passed on")
        session.isActive = false
        val now = SystemClock.uptimeMillis()
        audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
        audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0))
        main.postDelayed({ session.isActive = true }, 1_000)
    }

    private companion object {
        val PRESSES = setOf(
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_MEDIA_PAUSE,
            KeyEvent.KEYCODE_HEADSETHOOK,
        )
    }
}
