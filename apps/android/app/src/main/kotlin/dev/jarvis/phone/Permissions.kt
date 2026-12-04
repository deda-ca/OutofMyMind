package dev.jarvis.phone

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.AlertDialog
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings as AndroidSettings

/**
 * What the app asks for after pairing, each once and each explained first (docs/android.md, Setting it up): the
 * microphone, notifications, Bluetooth, alarms over the lock screen, exact alarms, and leaving battery optimisation.
 * Some are Android's permission prompt, some a page of Android's settings. [step] is called again when the activity
 * comes back (onResume, or a permission's answer) and asks the next one; [onDone] once all have been asked.
 */
class Permissions(private val activity: Activity, private val onDone: () -> Unit) {
    private class Ask(val why: String, val needed: () -> Boolean, val ask: () -> Unit)

    private val asked = HashSet<Int>()
    private var showing = false
    private var finished = false

    private val asks: List<Ask> = listOfNotNull(
        Ask(
            "Jarvis listens through the microphone while it is awake (after you press its button), and never while asleep.",
            { !granted(Manifest.permission.RECORD_AUDIO) },
            { activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST) },
        ),
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Ask(
                "Jarvis shows its reminders, timers and alarms as notifications, and its state while it runs.",
                { !granted(Manifest.permission.POST_NOTIFICATIONS) },
                { activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST) },
            )
        } else {
            null
        },
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Ask(
                "Jarvis uses a Bluetooth headset's microphone when one is connected.",
                { !granted(Manifest.permission.BLUETOOTH_CONNECT) },
                { activity.requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), REQUEST) },
            )
        } else {
            null
        },
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            Ask(
                "Timers and alarms ring over the lock screen, like the clock app's. On the next page, allow Jarvis full-screen notifications.",
                { !activity.getSystemService(NotificationManager::class.java).canUseFullScreenIntent() },
                { settingsPage(AndroidSettings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT) },
            )
        } else {
            null
        },
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Ask(
                "Timers and alarms are set on the phone ahead of time, so they ring on time even without a connection. On the next page, allow Jarvis alarms.",
                { !activity.getSystemService(AlarmManager::class.java).canScheduleExactAlarms() },
                { settingsPage(AndroidSettings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM) },
            )
        } else {
            null
        },
        Ask(
            "To stay connected with the screen off, so notifications arrive, Jarvis needs to be left out of battery optimisation.",
            { !activity.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(activity.packageName) },
            { settingsPage(AndroidSettings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS) },
        ),
    )

    /** Asks the next one not yet asked, or calls [onDone]. */
    fun step() {
        if (showing || finished) return
        val index = asks.indices.firstOrNull { it !in asked && asks[it].needed() }
        if (index == null) {
            finished = true
            onDone()
            return
        }
        asked += index
        showing = true
        AlertDialog.Builder(activity)
            .setTitle("Jarvis needs")
            .setMessage(asks[index].why)
            .setCancelable(false)
            .setPositiveButton("Continue") { _, _ ->
                showing = false
                asks[index].ask()
            }
            .setNegativeButton("Not now") { _, _ ->
                showing = false
                step()
            }
            .show()
    }

    private fun granted(permission: String) = activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun settingsPage(action: String) {
        try {
            activity.startActivity(Intent(action, Uri.parse("package:${activity.packageName}")))
        } catch (_: Exception) {
            activity.startActivity(Intent(AndroidSettings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
        }
    }

    companion object {
        const val REQUEST = 7
    }
}
