package dev.jarvis.phone

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.telephony.PhoneStateListener
import android.telephony.TelephonyManager
import java.util.concurrent.Executor

/**
 * Tells when a phone call rings or is under way, so Jarvis gives up the microphone and sleeps (docs/android.md,
 * Running with the screen off). Android 12+: the audio mode, which needs no permission; before: the call state.
 */
class Calls(context: Context, private val main: Executor, private val onCall: () -> Unit) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val telephony = context.getSystemService(TelephonyManager::class.java)
    private var modeListener: AudioManager.OnModeChangedListener? = null

    @Suppress("DEPRECATION")
    private val stateListener = object : PhoneStateListener() {
        @Deprecated("Deprecated in Java")
        override fun onCallStateChanged(state: Int, phoneNumber: String?) {
            if (state != TelephonyManager.CALL_STATE_IDLE) onCall()
        }
    }

    fun start() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val listener = AudioManager.OnModeChangedListener { mode -> if (mode in CALL_MODES) onCall() }
            audio.addOnModeChangedListener(main, listener)
            modeListener = listener
        } else {
            @Suppress("DEPRECATION")
            telephony.listen(stateListener, PhoneStateListener.LISTEN_CALL_STATE)
        }
    }

    fun stop() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            modeListener?.let { audio.removeOnModeChangedListener(it) }
            modeListener = null
        } else {
            @Suppress("DEPRECATION")
            telephony.listen(stateListener, PhoneStateListener.LISTEN_NONE)
        }
    }

    /** Whether a call is ringing or under way now. */
    val inCall: Boolean get() = audio.mode in CALL_MODES

    private companion object {
        val CALL_MODES = setOf(AudioManager.MODE_RINGTONE, AudioManager.MODE_IN_CALL, AudioManager.MODE_CALL_SCREENING)
    }
}
