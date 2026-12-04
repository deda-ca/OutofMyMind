package dev.jarvis.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** An alarm set ahead going off, and the notifications' ⏹ Stop, 💤 Snooze and ✓ Got it. */
class AlertReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = Alerts.idOf(intent) ?: return
        val alerts = Alerts.of(context)
        when (intent.action) {
            ACTION_FIRE -> alerts.fire(id)
            ACTION_STOP -> alerts.act(id, Protocol.AlertAction.STOP)
            ACTION_SNOOZE -> alerts.act(id, Protocol.AlertAction.SNOOZE)
            ACTION_ACK -> alerts.act(id, Protocol.AlertAction.ACK)
        }
    }

    companion object {
        const val ACTION_FIRE = "dev.jarvis.phone.alert.FIRE"
        const val ACTION_STOP = "dev.jarvis.phone.alert.STOP"
        const val ACTION_SNOOZE = "dev.jarvis.phone.alert.SNOOZE"
        const val ACTION_ACK = "dev.jarvis.phone.alert.ACK"
    }
}
