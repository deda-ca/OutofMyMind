package dev.jarvis.phone

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.util.Log

/**
 * The microphone while Jarvis is awake: 16 kHz mono 16-bit, `VOICE_COMMUNICATION` (the phone's echo cancellation and
 * noise suppression), routed to a Bluetooth headset's microphone when one is connected (`setCommunicationDevice`,
 * which puts the headset in call mode only while this is open). Each 100 ms goes to [onChunk] as little-endian bytes,
 * on the microphone's own thread. Opened on wake, closed on sleep (docs/android.md, The shell).
 */
class Microphone(context: Context, private val onChunk: (ByteArray) -> Unit, private val onError: (String) -> Unit) {
    private val audio = context.getSystemService(AudioManager::class.java)

    @Volatile
    private var running = false
    private var thread: Thread? = null
    private var routed = false

    val isOpen: Boolean get() = running

    /** Needs RECORD_AUDIO (asked for after pairing). Throws if the microphone can't be opened. */
    @SuppressLint("MissingPermission")
    fun open() {
        if (running) return
        val headset = routeToHeadset()
        val min = AudioRecord.getMinBufferSize(Protocol.MIC_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val record = AudioRecord(
            MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            Protocol.MIC_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min, CHUNK_BYTES * 4),
        )
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            unroute()
            throw IllegalStateException("The microphone couldn't be opened")
        }
        if (headset != null) record.preferredDevice = headset
        running = true
        record.startRecording()
        Log.i(TAG, "Microphone: open (${headset?.productName ?: "the phone's"})")
        thread = Thread({
            val buffer = ByteArray(CHUNK_BYTES)
            try {
                while (running) {
                    var filled = 0
                    while (filled < CHUNK_BYTES && running) {
                        val n = record.read(buffer, filled, CHUNK_BYTES - filled)
                        if (n < 0) throw IllegalStateException("The microphone stopped (error $n)")
                        filled += n
                    }
                    // AudioRecord's bytes are the platform's order, little-endian on every Android phone.
                    if (filled == CHUNK_BYTES) onChunk(buffer.copyOf())
                }
            } catch (e: Exception) {
                if (running) onError(e.message ?: "The microphone stopped")
                running = false
            } finally {
                record.stop()
                record.release()
            }
        }, "jarvis-mic").apply { start() }
    }

    fun close() {
        if (!running && thread == null) return
        running = false
        thread?.join(1000)
        thread = null
        unroute()
        Log.i(TAG, "Microphone: closed")
    }

    /** A Bluetooth headset's microphone, made the communication device; null when there is none. */
    private fun routeToHeadset(): AudioDeviceInfo? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val device = audio.availableCommunicationDevices.firstOrNull { it.type in HEADSET_TYPES } ?: return null
            routed = audio.setCommunicationDevice(device)
            return audio.getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull { it.type == device.type }
        }
        val input = audio.getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO } ?: return null
        @Suppress("DEPRECATION")
        audio.startBluetoothSco()
        @Suppress("DEPRECATION")
        audio.isBluetoothScoOn = true
        routed = true
        return input
    }

    private fun unroute() {
        if (!routed) return
        routed = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audio.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            audio.isBluetoothScoOn = false
            @Suppress("DEPRECATION")
            audio.stopBluetoothSco()
        }
    }

    companion object {
        /** 100 ms of 16 kHz 16-bit mono. */
        const val CHUNK_BYTES = Protocol.MIC_RATE / 1000 * Protocol.MIC_CHUNK_MS * 2
        private val HEADSET_TYPES = setOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET)
    }
}
