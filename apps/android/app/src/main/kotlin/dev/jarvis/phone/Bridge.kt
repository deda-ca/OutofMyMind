package dev.jarvis.phone

import android.util.Log
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * The bridge between the page (`/android`, in the WebView) and the shell (docs/android.md, The screen and the
 * bridge). The page doesn't sign in: everything it shows comes from the socket, which the shell holds.
 *
 * - **To the page**: every socket message (JSON, as the server sent it), and `{ type: 'shell', … }` (the shell's
 *   state, [Status.toJson]) whenever it changes and when asked.
 * - **From the page**: `press`, `new`, `answer` (`{ id, answer: 'yes' | 'no' }`), `turnOff`, and `state?`.
 * - The page posts with `jarvis.postMessage(JSON.stringify({ type: 'press' }))` and listens with
 *   `jarvis.onmessage = (event) => JSON.parse(event.data)`. Only a page from Jarvis's own https origin gets the
 *   `jarvis` object at all (`addWebMessageListener`'s allowed origins).
 */
class Bridge(webView: WebView, host: String, private val actions: Actions) {
    interface Actions {
        fun press()
        fun newConversation()
        fun answer(id: String, yes: Boolean)
        fun turnOff()
    }

    private var page: JavaScriptReplyProxy? = null

    /** The page has said something since it loaded: it is Jarvis's page for the phone, not a page without the bridge. */
    var spoke = false
        private set
    private val onMessage: (String) -> Unit = { post(it) }
    private val onChange: () -> Unit = { post(Status.toJson()) }
    private val origin = "https://$host"

    val supported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)

    init {
        if (supported) {
            WebViewCompat.addWebMessageListener(webView, "jarvis", setOf(origin)) { _, message, sourceOrigin, isMainFrame, reply ->
                // The allowed origins already hold it to Jarvis's; and only the page itself, not a frame in it.
                if (!isMainFrame || sourceOrigin.toString().trimEnd('/') != origin) return@addWebMessageListener
                page = reply
                spoke = true
                fromPage(message)
            }
            Status.messageObservers.add(onMessage)
            Status.observers.add(onChange)
        } else {
            Log.w(TAG, "Bridge: this WebView has no message listener; the native screen is used")
        }
    }

    fun close() {
        Status.messageObservers.remove(onMessage)
        Status.observers.remove(onChange)
        page = null
    }

    /** A new page loaded: it says `state?` once ready, which gives the shell its reply proxy again. */
    fun pageChanged() {
        page = null
        spoke = false
    }

    private fun fromPage(message: WebMessageCompat) {
        val json = try {
            JSONObject(message.data ?: return)
        } catch (_: Exception) {
            return
        }
        when (json.optString("type")) {
            "press" -> actions.press()
            "new" -> actions.newConversation()
            "answer" -> actions.answer(json.optString("id"), json.optString("answer") == "yes")
            "turnOff" -> actions.turnOff()
            "state?" -> post(Status.toJson())
            else -> Log.i(TAG, "Bridge: unknown message from the page: ${json.optString("type")}")
        }
    }

    private fun post(text: String) {
        try {
            page?.postMessage(text)
        } catch (e: Exception) {
            Log.w(TAG, "Bridge: couldn't post to the page (${e.message})")
            page = null
        }
    }
}
