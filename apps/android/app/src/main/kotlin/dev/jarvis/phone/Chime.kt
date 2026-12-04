package dev.jarvis.phone

import android.media.AudioFormat
import android.media.AudioTrack
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.sin

/**
 * The chimes, made in code as the web client's (apps/client/src/components/chime.ts): two short soft sine notes a
 * fifth apart, rising (A5, E6) on wake and falling on sleep. And the link's tones while awake: a low one when the
 * connection is lost, a high one when it is back. And two low notes, falling, when the server reports a problem: the
 * page says what (heard with the screen off, it says to look).
 */
object Chime {
    enum class Kind { WAKE, SLEEP, LOST, BACK, PROBLEM }

    private const val RATE = 24_000
    private const val LOW = 880.0
    private const val HIGH = 1318.5
    private const val NOTE_S = 0.16
    private const val STEP_S = 0.09
    private const val PEAK = 0.15
    private const val PROBLEM_HIGH = 392.0
    private const val PROBLEM_LOW = 311.1

    fun play(kind: Kind) {
        val pcm = samples(kind)
        val track = AudioTrack.Builder()
            .setAudioAttributes(Player.ATTRIBUTES)
            .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(pcm.size * 2)
            .build()
        track.write(pcm, 0, pcm.size)
        track.notificationMarkerPosition = pcm.size
        track.setPlaybackPositionUpdateListener(object : AudioTrack.OnPlaybackPositionUpdateListener {
            override fun onMarkerReached(t: AudioTrack) = t.release()
            override fun onPeriodicNotification(t: AudioTrack) {}
        })
        track.play()
    }

    /** The chime's samples, 24 kHz mono. */
    fun samples(kind: Kind): ShortArray {
        val notes = when (kind) {
            Kind.WAKE -> listOf(LOW, HIGH)
            Kind.SLEEP -> listOf(HIGH, LOW)
            Kind.LOST -> listOf(440.0)
            Kind.BACK -> listOf(HIGH)
            Kind.PROBLEM -> listOf(PROBLEM_HIGH, PROBLEM_LOW)
        }
        val length = ((STEP_S * (notes.size - 1) + NOTE_S + 0.02) * RATE).toInt()
        val mix = DoubleArray(length)
        notes.forEachIndexed { index, frequency ->
            val start = (index * STEP_S * RATE).toInt()
            val count = (NOTE_S * RATE).toInt()
            for (i in 0 until count) {
                val t = i.toDouble() / RATE
                mix[start + i] += sin(2 * PI * frequency * t) * envelope(t)
            }
        }
        return ShortArray(length) { (mix[it].coerceIn(-1.0, 1.0) * Short.MAX_VALUE).toInt().toShort() }
    }

    /** Up to the peak in 15 ms, then down to nothing by the note's end, both exponential (as Web Audio's ramps). */
    private fun envelope(t: Double): Double {
        val floor = 0.0001
        val attack = 0.015
        return if (t < attack) {
            floor * exp(ln(PEAK / floor) * t / attack)
        } else {
            PEAK * exp(ln(floor / PEAK) * (t - attack) / (NOTE_S - attack))
        }
    }
}
