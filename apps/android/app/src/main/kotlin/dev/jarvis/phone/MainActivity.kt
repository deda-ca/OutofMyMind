package dev.jarvis.phone

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.app.Activity
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.TextView

/**
 * The app's one screen (docs/android.md, The screen and the bridge):
 *
 * - **Unpaired**: "Scan the pairing code on AI → Devices"; the camera opens `jarvis://pair?…` here, and it pairs.
 * - **Paired**: the page `https://<host>/android` in a WebView, joined to the shell by the [Bridge]. Until that page
 *   exists, or when it can't load, the **native screen**: the conversation's name, the big round button (grey asleep,
 *   green awake, pulsing while Jarvis thinks or speaks), the words heard and the reply, Yes / No when a tool asks,
 *   New, Update, Turn off.
 *
 * Opening it starts [JarvisService].
 */
class MainActivity : Activity() {
    private lateinit var settings: Settings
    private lateinit var web: WebView
    private var bridge: Bridge? = null
    private var permissions: Permissions? = null
    private var pageFailed = false
    private var pulse: ValueAnimator? = null
    private var pairing = ""
    private val observer: () -> Unit = { draw() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = Settings(this)
        setContentView(R.layout.activity_main)
        web = findViewById(R.id.web)
        findViewById<Button>(R.id.press).setOnClickListener { JarvisService.instance?.press() ?: JarvisService.start(this) }
        findViewById<Button>(R.id.newConversation).setOnClickListener { JarvisService.instance?.newConversation() }
        findViewById<Button>(R.id.yes).setOnClickListener { answer(true) }
        findViewById<Button>(R.id.no).setOnClickListener { answer(false) }
        findViewById<Button>(R.id.turnOff).setOnClickListener { turnOff() }
        findViewById<Button>(R.id.retry).setOnClickListener { loadPage() }
        findViewById<Button>(R.id.update).setOnClickListener { update() }
        findViewById<TextView>(R.id.version).text = "Jarvis ${BuildConfig.VERSION_NAME}"
        if (savedInstanceState == null) handle(intent)
        if (settings.paired) begin()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
    }

    override fun onStart() {
        super.onStart()
        Status.observers.add(observer)
        draw()
    }

    override fun onResume() {
        super.onResume()
        permissions?.step()
    }

    override fun onStop() {
        Status.observers.remove(observer)
        super.onStop()
    }

    override fun onDestroy() {
        bridge?.close()
        pulse?.cancel()
        web.destroy()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == Permissions.REQUEST) this.permissions?.step()
    }

    // ── Pairing ─────────────────────────────────────────────────────────────

    private fun handle(intent: Intent?) {
        val data = intent?.data?.toString() ?: return
        // Taken once: a code is good once, so the same intent (the screen turned) mustn't pair again.
        intent.data = null
        val link = Pairing.parse(data)
        if (link == null) {
            pairing = "That isn't a Jarvis pairing link."
            draw()
            return
        }
        pairing = "Pairing with ${link.host}…"
        draw()
        Thread {
            val outcome = Pairing.pair(link, BuildConfig.VERSION_NAME)
            runOnUiThread { paired(link, outcome) }
        }.start()
    }

    private fun paired(link: Pairing.Link, outcome: Pairing.Outcome) {
        when (outcome) {
            is Pairing.Outcome.Paired -> {
                JarvisService.instance?.turnOff()
                settings.pair(link.host, outcome.token)
                settings.permissionsAsked = false
                pairing = ""
                Status.connection = Status.Connection.OFF
                Status.problem = ""
                begin()
            }
            Pairing.Outcome.BadCode -> pairing = "That code didn't work: it may have expired or been used. Make a new one on AI → Devices and scan it again."
            is Pairing.Outcome.Failed -> pairing = outcome.why
        }
        draw()
    }

    /** Paired: the permissions the first time, then the service and the page. */
    private fun begin() {
        if (!settings.permissionsAsked) {
            permissions = Permissions(this) {
                settings.permissionsAsked = true
                permissions = null
                begin()
            }.also { it.step() }
            draw()
            return
        }
        JarvisService.start(this)
        if (bridge == null) bridge = Bridge(web, settings.host, object : Bridge.Actions {
            override fun press() {
                JarvisService.instance?.press()
            }

            override fun newConversation() {
                JarvisService.instance?.newConversation()
            }

            override fun answer(id: String, yes: Boolean) {
                JarvisService.instance?.answer(id, yes)
            }

            override fun control(action: String) {
                JarvisService.instance?.control(action)
            }

            override fun requestConversation() {
                JarvisService.instance?.requestConversation()
            }

            override fun alert(id: String, action: Protocol.AlertAction) = Alerts.of(this@MainActivity).act(id, action)

            override fun update() = this@MainActivity.update()

            override fun turnOff() = this@MainActivity.turnOff()
        })
        loadPage()
    }

    // ── The page ────────────────────────────────────────────────────────────

    private fun loadPage() {
        val host = settings.host
        pageFailed = bridge?.supported != true
        if (pageFailed) return draw()
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = true
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // Jarvis's own pages stay here; anything else opens in the browser.
                if (request.url.scheme == "https" && request.url.authority == host) return false
                startActivity(Intent(Intent.ACTION_VIEW, request.url))
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                bridge?.pageChanged()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                // Jarvis's client answers any path, so a page that loads isn't proof: the phone's page says `state?`.
                web.postDelayed({ if (bridge?.spoke != true) failed() }, PAGE_SPEAKS_MS)
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // The page's process crashed or was reclaimed: this WebView is done; the screen starts again.
                recreate()
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) failed()
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame && response.statusCode >= 400) failed()
            }
        }
        web.loadUrl(Uri.Builder().scheme("https").encodedAuthority(host).path(Protocol.PAGE_PATH).build().toString())
        draw()
    }

    private fun failed() {
        pageFailed = true
        draw()
    }

    // ── Buttons ─────────────────────────────────────────────────────────────

    private fun answer(yes: Boolean) {
        val id = Status.ask?.first ?: return
        JarvisService.instance?.answer(id, yes)
    }

    private fun turnOff() {
        JarvisService.turnOff(this)
        finish()
    }

    private fun update() {
        val host = settings.host
        val button = findViewById<Button>(R.id.update)
        button.isEnabled = false
        button.text = "Downloading…"
        Thread {
            Updater.install(this, host) { why ->
                runOnUiThread {
                    Status.problem = why
                    Status.changed()
                }
            }
            runOnUiThread {
                button.isEnabled = true
                draw()
            }
        }.start()
    }

    // ── Drawing ─────────────────────────────────────────────────────────────

    private fun draw() {
        val paired = settings.paired
        val showPage = paired && !pageFailed && permissions == null && bridge?.supported == true
        findViewById<View>(R.id.unpaired).visibility = if (paired) View.GONE else View.VISIBLE
        web.visibility = if (showPage) View.VISIBLE else View.GONE
        findViewById<View>(R.id.fallback).visibility = if (paired && !showPage) View.VISIBLE else View.GONE

        if (!paired) {
            val message = findViewById<TextView>(R.id.pairStatus)
            message.text = when {
                pairing.isNotEmpty() -> pairing
                settings.removed -> "This phone was removed from Jarvis: pair again."
                else -> ""
            }
            return
        }

        findViewById<TextView>(R.id.conversation).text = Status.conversation?.title?.ifEmpty { null } ?: "Jarvis"
        findViewById<TextView>(R.id.connection).text = when {
            Status.problem.isNotEmpty() -> Status.problem
            Status.connection == Status.Connection.CONNECTING -> "Connecting…"
            Status.connection == Status.Connection.OFF -> "Off: press the button to start."
            pageFailed && bridge?.supported == true -> "Can't reach Jarvis's page: this is the simple screen."
            else -> ""
        }
        val press = findViewById<Button>(R.id.press)
        press.text = when {
            Status.activity == Protocol.Activity.SPEAKING -> "Speaking"
            Status.activity == Protocol.Activity.THINKING -> "Thinking"
            Status.awake -> "Listening"
            else -> "Asleep"
        }
        press.backgroundTintList = ColorStateList.valueOf(if (Status.awake || Status.busy) GREEN else GREY)
        if (Status.busy) {
            if (pulse == null) pulse = ObjectAnimator.ofFloat(press, View.ALPHA, 1f, 0.55f).apply {
                duration = 700
                repeatMode = ValueAnimator.REVERSE
                repeatCount = ValueAnimator.INFINITE
                start()
            }
        } else {
            pulse?.cancel()
            pulse = null
            press.alpha = 1f
        }
        findViewById<TextView>(R.id.heard).text = Status.hearing.ifEmpty { Status.heard }
        findViewById<TextView>(R.id.reply).text = Status.reply
        findViewById<TextView>(R.id.messages).text = Status.messages.takeLast(6).joinToString("\n\n") { "${if (it.role == "user") "You" else "Jarvis"}: ${it.text}" }
        val ask = Status.ask
        findViewById<View>(R.id.askRow).visibility = if (ask != null) View.VISIBLE else View.GONE
        findViewById<TextView>(R.id.askText).text = ask?.second ?: ""
        val update = Status.update
        findViewById<Button>(R.id.update).apply {
            visibility = if (update != null) View.VISIBLE else View.GONE
            if (isEnabled) text = "Update to ${update?.version ?: ""}"
        }
        findViewById<View>(R.id.retry).visibility = if (pageFailed && bridge?.supported == true) View.VISIBLE else View.GONE
    }

    private companion object {
        val GREEN = Color.parseColor("#2E9E5B")
        val GREY = Color.parseColor("#6B7280")
        /** How long a loaded page has to say `state?` before the native screen is shown instead. */
        const val PAGE_SPEAKS_MS = 6_000L
    }
}
