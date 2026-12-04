package dev.jarvis.phone

import android.app.Activity
import android.os.Bundle
import android.util.Log

/**
 * The headset's assistant gesture (a long press on most headsets, `ACTION_VOICE_COMMAND`): Android sends it whatever
 * is playing, so it always wakes Jarvis (docs/android.md, The headset button). No window: it wakes and goes.
 */
class VoiceCommandActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Log.i(TAG, "Voice command: ${intent?.action}")
        if (Settings(this).paired) JarvisService.wake(this)
        finish()
    }
}
