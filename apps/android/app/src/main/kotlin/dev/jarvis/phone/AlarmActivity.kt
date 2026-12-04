package dev.jarvis.phone

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.TextView

/** A ringing timer or alarm over the lock screen, like the clock app's: its title, ⏹ Stop and 💤 Snooze. */
class AlarmActivity : Activity() {
    private val observer: () -> Unit = { draw() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        setContentView(R.layout.activity_alarm)
        findViewById<Button>(R.id.stop).setOnClickListener { Alerts.of(this).stop() }
        findViewById<Button>(R.id.snooze).setOnClickListener { Alerts.of(this).snooze() }
    }

    override fun onStart() {
        super.onStart()
        Status.observers.add(observer)
        draw()
    }

    override fun onStop() {
        Status.observers.remove(observer)
        super.onStop()
    }

    private fun draw() {
        val alert = Status.ringing ?: return finish()
        findViewById<TextView>(R.id.kind).text = if (alert.kind == Alert.Kind.TIMER) "Timer" else "Alarm"
        findViewById<TextView>(R.id.title).text = alert.title
        findViewById<TextView>(R.id.text).text = alert.text
    }
}
