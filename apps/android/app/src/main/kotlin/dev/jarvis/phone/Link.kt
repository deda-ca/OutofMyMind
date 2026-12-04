package dev.jarvis.phone

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

/**
 * The listen socket (docs/android.md, The connection): `wss://<host>/api/v1/assistant/listen`, signed in with the
 * device token in the protocol list, open all the time while the service runs. Pings every 25 s (under HAProxy's idle
 * timeout), opens again after a drop with [Backoff] and at once on a network change. A 401, or the server closing
 * it with 4001, means the phone was removed: it stops for good. Callbacks run on the main thread.
 *
 * Audio is sent only once the session is ready for it ([startAudio]: after `welcome`, and `wake` when awake, since a new
 * session starts asleep and drops audio). Until then (a press while it reconnects) it is kept, up to a minute, so the
 * first words aren't lost.
 */
class Link(context: Context, private val host: String, private val token: String, private val listener: Listener) {
    interface Listener {
        /** The messages to send first on every open (hello, then alert actions kept while it was closed). */
        fun greeting(): List<String>
        fun onOpen()
        fun onText(text: String)
        fun onAudio(bytes: ByteArray)
        /** Closed: it opens again by itself unless [removed]. */
        fun onClosed(removed: Boolean)
    }

    private val main = Handler(Looper.getMainLooper())
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val backoff = Backoff()
    private val client = OkHttpClient.Builder()
        .pingInterval(PING_S, TimeUnit.SECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .build()
    private var socket: WebSocket? = null
    private var running = false
    private val kept = ArrayDeque<ByteArray>()

    @Volatile
    var isOpen = false
        private set
    /** The session takes audio: set by [startAudio], cleared on every open. Guarded by [kept]. */
    private var audioReady = false

    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            // Only while waiting to try again (not while a try is under way: this is also called on registering).
            main.post { if (running && socket == null) reopenNow("network") }
        }

        override fun onLost(network: Network) {
            // Wi-Fi to mobile data: the old socket is on a network that's gone; a ping would find out in 25 s.
            main.post { if (running && isOpen) reopenNow("network lost") }
        }
    }

    fun start() {
        if (running) return
        running = true
        connectivity.registerDefaultNetworkCallback(network)
        open()
    }

    fun stop() {
        running = false
        try {
            connectivity.unregisterNetworkCallback(network)
        } catch (_: Exception) {
        }
        main.removeCallbacksAndMessages(null)
        isOpen = false
        socket?.close(1000, "off")
        socket = null
        synchronized(kept) { kept.clear() }
    }

    /** A JSON message; dropped while closed (the [greeting] brings the server up to date on the next open). */
    fun send(text: String): Boolean = isOpen && socket?.send(text) == true

    /** 100 ms of the microphone (its thread). Kept until the session takes audio, then sent in order. */
    fun sendAudio(bytes: ByteArray) = synchronized(kept) {
        if (isOpen && audioReady && socket?.send(bytes.toByteString()) == true) return@synchronized
        kept.addLast(bytes)
        while (kept.size > KEEP_CHUNKS) kept.removeFirst()
    }

    /** The session takes audio now (after `welcome`, and `wake` if awake): what was kept goes first. */
    fun startAudio() = synchronized(kept) {
        val ws = socket ?: return@synchronized
        audioReady = true
        while (kept.isNotEmpty()) ws.send(kept.removeFirst().toByteString())
    }

    /** Forget kept audio (Jarvis went to sleep before the socket opened). */
    fun dropAudio() = synchronized(kept) { kept.clear() }

    private fun open() {
        if (!running) return
        val request = Request.Builder()
            .url("wss://$host${Protocol.LISTEN_PATH}")
            .header("Sec-WebSocket-Protocol", Protocol.protocols(token).joinToString(", "))
            .build()
        Log.i(TAG, "Link: opening wss://$host${Protocol.LISTEN_PATH}")
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                synchronized(kept) { audioReady = false }
                for (text in listener.greeting()) webSocket.send(text)
                main.post {
                    if (webSocket !== socket) return@post
                    isOpen = true
                    backoff.reset()
                    Log.i(TAG, "Link: open")
                    listener.onOpen()
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                main.post { if (webSocket === socket) listener.onText(text) }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                // Audio straight to the player, off the main thread.
                if (webSocket === socket) listener.onAudio(bytes.toByteArray())
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                main.post { if (webSocket === socket) lost(code == Protocol.CLOSE_REMOVED, "closed $code $reason") }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                main.post { if (webSocket === socket) lost(code == Protocol.CLOSE_REMOVED, "closed $code $reason") }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                main.post { if (webSocket === socket) lost(response?.code == 401, t.message ?: t.javaClass.simpleName) }
            }
        })
    }

    private fun lost(removed: Boolean, why: String) {
        val wasOpen = isOpen
        isOpen = false
        socket = null
        if (removed) {
            Log.w(TAG, "Link: this phone was removed from Jarvis ($why)")
            running = false
            listener.onClosed(true)
            return
        }
        if (!running) return
        val delay = backoff.next()
        Log.i(TAG, "Link: lost ($why); again in ${delay / 1000} s")
        if (wasOpen) listener.onClosed(false)
        main.postDelayed({ open() }, delay)
    }

    private fun reopenNow(why: String) {
        Log.i(TAG, "Link: $why, opening again now")
        main.removeCallbacksAndMessages(null)
        backoff.reset()
        val old = socket
        socket = null
        val wasOpen = isOpen
        isOpen = false
        old?.cancel()
        if (wasOpen) listener.onClosed(false)
        open()
    }

    companion object {
        /** HAProxy closes an idle socket after 30–50 s; 25 s keeps under it. */
        const val PING_S = 25L
        /** A minute of audio at 100 ms a message. */
        const val KEEP_CHUNKS = 600
    }
}

/** The log tag: `adb logcat -s Jarvis`. */
const val TAG = "Jarvis"
