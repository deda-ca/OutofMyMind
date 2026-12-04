package dev.jarvis.phone

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.provider.Settings as AndroidSettings
import android.util.Log
import okhttp3.Request
import org.json.JSONObject

/**
 * Update (docs/android.md): Jarvis serves the newest APK (`/api/v1/android/app.apk`) and its version
 * (`/api/v1/android/version`, and `welcome` on the socket). When it is newer than this app's versionCode, the screen
 * shows Update: the APK is downloaded and handed to Android's installer, which asks to confirm.
 */
object Updater {
    /** The newest app on Jarvis; null if none or unreachable. Blocking: call it off the main thread. */
    fun check(host: String): AppVersion? = try {
        Pairing.http().newCall(Request.Builder().url("https://$host${Protocol.VERSION_PATH}").build()).execute().use { response ->
            if (!response.isSuccessful) return null
            val json = JSONObject(response.body.string())
            if (!json.optBoolean("available")) null else Protocol.appVersion(json)
        }
    } catch (e: Exception) {
        Log.i(TAG, "Updater: no version from Jarvis (${e.message})")
        null
    }

    /** Downloads the APK and starts the install; [onProblem] (main thread or not) says why it didn't. Blocking. */
    fun install(context: Context, host: String, onProblem: (String) -> Unit) {
        if (!context.packageManager.canRequestPackageInstalls()) {
            // Allowed once, on Android's own page: "Install unknown apps" for Jarvis.
            context.startActivity(
                Intent(AndroidSettings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            onProblem("Allow Jarvis to install apps, then press Update again.")
            return
        }
        try {
            val installer = context.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply { setAppPackageName(context.packageName) }
            val sessionId = installer.createSession(params)
            installer.openSession(sessionId).use { session ->
                Pairing.http().newCall(Request.Builder().url("https://$host${Protocol.APK_PATH}").build()).execute().use { response ->
                    if (!response.isSuccessful) throw IllegalStateException("Jarvis answered ${response.code}")
                    session.openWrite("jarvis.apk", 0, response.body.contentLength()).use { out ->
                        response.body.byteStream().copyTo(out)
                        session.fsync(out)
                    }
                }
                val done = PendingIntent.getBroadcast(
                    context,
                    sessionId,
                    Intent(context, UpdateReceiver::class.java),
                    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                session.commit(done.intentSender)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Updater: ${e.message}")
            onProblem("The update couldn't be installed: ${e.message}")
        }
    }
}

/** The installer's answer: shows Android's confirmation when it asks for one. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        Log.i(TAG, "Updater: status $status ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""}")
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION")
            val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
            context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }
}
