package dev.jarvis.phone

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * What the app remembers: Jarvis's host and the device token (encrypted with a key that never leaves the Android
 * Keystore, as v1 kept its access key), whether Jarvis is on, the permissions asked, and what [Alerts] keeps: the
 * alarms set ahead, the ones that rang, and the actions waiting for the socket.
 */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("jarvis", Context.MODE_PRIVATE)

    /** Jarvis's host, e.g. "jarvis.deda.ca" (no scheme, no path). Empty until paired. */
    val host: String get() = prefs.getString("host", "") ?: ""

    /** The device token; empty until paired, or when the Keystore key is gone (pair again). */
    val token: String get() = prefs.getString("token", null)?.let { decrypt(it) } ?: ""

    val paired: Boolean get() = host.isNotEmpty() && token.isNotEmpty()

    fun pair(host: String, token: String) {
        prefs.edit().putString("host", host).putString("token", encrypt(token)).putBoolean("removed", false).apply()
    }

    /** The device was removed on Jarvis (a 401): the token is dropped and the app shows "pair again". */
    fun unpair(removed: Boolean) {
        prefs.edit().remove("token").putBoolean("removed", removed).apply()
    }

    val removed: Boolean get() = prefs.getBoolean("removed", false)

    /** On from opening the app until Turn off: a reboot offers to start it again only when it was on. */
    var on: Boolean
        get() = prefs.getBoolean("on", false)
        set(value) = prefs.edit().putBoolean("on", value).apply()

    /** The permissions were asked, once, after pairing. */
    var permissionsAsked: Boolean
        get() = prefs.getBoolean("permissionsAsked", false)
        set(value) = prefs.edit().putBoolean("permissionsAsked", value).apply()

    /** The alarms set ahead, as the server last sent them (JSON), so a reboot can set them again. */
    var upcoming: String?
        get() = prefs.getString("upcoming", null)
        set(value) = prefs.edit().putString("upcoming", value).apply()

    /** [AlarmBook] as JSON. */
    var alarmBook: String?
        get() = prefs.getString("alarmBook", null)
        set(value) = prefs.edit().putString("alarmBook", value).apply()

    /** Messages for the socket made while it was closed (an alarm stopped offline): sent, in order, when it opens. */
    @Synchronized
    fun queue(message: String) {
        val list = outbox().apply { put(message) }
        // A few hundred at most: an alarm's Stop doesn't need more.
        while (list.length() > 200) list.remove(0)
        prefs.edit().putString("outbox", list.toString()).apply()
    }

    @Synchronized
    fun takeOutbox(): List<String> {
        val list = outbox()
        prefs.edit().remove("outbox").apply()
        return (0 until list.length()).map { list.getString(it) }
    }

    private fun outbox(): JSONArray = try {
        JSONArray(prefs.getString("outbox", "[]"))
    } catch (_: Exception) {
        JSONArray()
    }

    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    private fun encrypt(text: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val sealed = cipher.iv + cipher.doFinal(text.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(sealed, Base64.NO_WRAP)
    }

    private fun decrypt(stored: String): String? = try {
        val bytes = Base64.decode(stored, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, bytes, 0, 12))
        String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
    } catch (_: Exception) {
        null // the Keystore key is gone (app data restored elsewhere): pair again
    }

    private companion object {
        const val KEY_ALIAS = "jarvis-device-token"
    }
}
