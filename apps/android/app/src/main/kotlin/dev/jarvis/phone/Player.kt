package dev.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.util.concurrent.LinkedBlockingQueue

/**
 * The reply's voice (docs/android.md, The shell): the server's binary audio (24 kHz mono 16-bit PCM) played on a
 * streaming `AudioTrack` as it arrives, sentence by sentence between `say` begin and end. `pause`, `resume` and `stop`
 * act on it at once. What it is doing (`playing`, `paused`, `idle`) goes to [onState] on the main thread, and from
 * there to the server (`playback`). While it speaks, music is turned down (audio focus).
 */
class Player(context: Context, private val onState: (String) -> Unit) {
    private sealed interface Item {
        class Audio(val pcm: ByteArray) : Item
        data object Begin : Item
        data object End : Item
    }

    private val audio = context.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val queue = LinkedBlockingQueue<Item>()
    private val lock = Object()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(ATTRIBUTES).build()

    /** Sentences begun and not yet ended (the server is still sending one). */
    private var open = 0
    private var paused = false
    /** Bumped by stop: audio already taken from the queue is dropped. */
    @Volatile
    private var generation = 0
    @Volatile
    private var closed = false
    @Volatile
    var state = "idle"
        private set

    private val track: AudioTrack = AudioTrack.Builder()
        .setAudioAttributes(ATTRIBUTES)
        .setAudioFormat(AudioFormat.Builder().setSampleRate(Protocol.SPEECH_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
        .setTransferMode(AudioTrack.MODE_STREAM)
        .setBufferSizeInBytes(maxOf(AudioTrack.getMinBufferSize(Protocol.SPEECH_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT), Protocol.SPEECH_RATE / 5 * 2))
        .build()

    private val worker = Thread({ loop() }, "jarvis-player").apply { start() }

    /** False after a stop until the next `say` begin: audio still on its way for the sentence cut short is dropped. */
    @Volatile
    private var accepting = true

    /** `say` begin. */
    fun begin() {
        accepting = true
        queue.put(Item.Begin)
    }

    /** Audio from the socket (any thread). */
    fun audio(pcm: ByteArray) {
        if (accepting) queue.put(Item.Audio(pcm))
    }

    /** `say` end. */
    fun end() = queue.put(Item.End)

    fun pause() = synchronized(lock) {
        if (state != "playing") return
        paused = true
        track.pause()
        report("paused")
    }

    fun resume() = synchronized(lock) {
        if (!paused) return
        paused = false
        lock.notifyAll()
        if (state == "paused") {
            track.play()
            report("playing")
        }
    }

    /** Stops what is said now, and drops what was sent for it. */
    fun stop() = synchronized(lock) {
        accepting = false
        generation++
        queue.clear()
        open = 0
        paused = false
        track.pause()
        track.flush()
        lock.notifyAll()
        idle()
    }

    fun close() {
        closed = true
        worker.interrupt()
        worker.join(500)
        track.release()
        audio.abandonAudioFocusRequest(focus)
    }

    private fun loop() {
        try {
            while (!closed) {
                // Nothing more within a moment, and no sentence under way: it has finished speaking.
                val item = queue.poll(150, java.util.concurrent.TimeUnit.MILLISECONDS)
                if (item == null) {
                    synchronized(lock) { if (open == 0 && state == "playing") drainThenIdle() }
                    continue
                }
                when (item) {
                    Item.Begin -> synchronized(lock) { open++ }
                    Item.End -> synchronized(lock) { open = maxOf(0, open - 1) }
                    is Item.Audio -> write(item.pcm)
                }
            }
        } catch (_: InterruptedException) {
            // closing
        }
    }

    private fun write(pcm: ByteArray) {
        val gen = generation
        synchronized(lock) {
            while (paused && gen == generation && !closed) lock.wait(200)
            if (gen != generation) return
            if (state != "playing") {
                audio.requestAudioFocus(focus)
                track.play()
                report("playing")
            }
        }
        // In pieces of 100 ms, so pause and stop take hold quickly.
        var at = 0
        while (at < pcm.size && !closed) {
            synchronized(lock) {
                while (paused && gen == generation && !closed) lock.wait(200)
            }
            if (gen != generation) return
            val n = track.write(pcm, at, minOf(PIECE_BYTES, pcm.size - at))
            if (n <= 0) return
            at += n
        }
    }

    /**
     * Called with the lock: lets what is buffered play out (about 0.2 s), then idle, unless the next sentence starts
     * within half a second (between sentences of one reply Jarvis is still speaking).
     */
    private fun drainThenIdle() {
        val gen = generation
        lock.wait(500)
        if (gen == generation && queue.isEmpty() && open == 0 && !paused) {
            track.stop()
            idle()
        }
    }

    private fun idle() {
        audio.abandonAudioFocusRequest(focus)
        report("idle")
    }

    private fun report(next: String) {
        if (state == next) return
        state = next
        Log.i(TAG, "Player: $next")
        main.post { onState(next) }
    }

    companion object {
        /** Media, so Android counts Jarvis as the app that played last: the headset's button is then Jarvis's. */
        val ATTRIBUTES: AudioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        private const val PIECE_BYTES = Protocol.SPEECH_RATE / 10 * 2
    }
}
