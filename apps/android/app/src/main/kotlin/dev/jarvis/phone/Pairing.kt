package dev.jarvis.phone

import android.os.Build
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

/**
 * Pairing (docs/devices.md, Pairing): the camera opens `jarvis://pair?host=<host>&code=<code>` in the app, which sends
 * the code with the phone's name and its version to `POST https://<host>/api/v1/ai/device/pair` and gets the device
 * token back, once.
 */
object Pairing {
    data class Link(val host: String, val code: String)

    /** The pairing link's host and code; null if it isn't one (a wrong scheme, no host, not six digits). */
    fun parse(link: String): Link? {
        val uri = try {
            URI(link.trim())
        } catch (_: Exception) {
            return null
        }
        if (uri.scheme != "jarvis" || uri.authority != "pair") return null
        val query = (uri.rawQuery ?: return null).split('&').mapNotNull { part ->
            val at = part.indexOf('=')
            if (at <= 0) null else part.substring(0, at) to java.net.URLDecoder.decode(part.substring(at + 1), "UTF-8")
        }.toMap()
        val host = query["host"]?.trim()?.lowercase() ?: return null
        val code = query["code"]?.trim() ?: return null
        if (!HOST.matches(host) || !CODE.matches(code)) return null
        return Link(host, code)
    }

    sealed interface Outcome {
        data class Paired(val token: String) : Outcome
        /** The code was wrong, used or expired (the server says which only as one answer). */
        data object BadCode : Outcome
        data class Failed(val why: String) : Outcome
    }

    /** The exchange. Blocking: call it off the main thread. */
    fun pair(link: Link, app: String, client: OkHttpClient = http()): Outcome {
        val body = JSONObject()
            .put("code", link.code)
            .put("name", phoneName())
            .put("app", app)
            .put("kind", "android")
            .toString()
            .toRequestBody("application/json".toMediaType())
        val request = Request.Builder().url("https://${link.host}${Protocol.PAIR_PATH}").post(body).build()
        return try {
            client.newCall(request).execute().use { response ->
                val text = response.body.string()
                when {
                    response.code == 401 -> Outcome.BadCode
                    response.code == 429 -> Outcome.Failed("Too many tries: wait a few minutes, then make a new code.")
                    !response.isSuccessful -> Outcome.Failed("Jarvis answered ${response.code}.")
                    else -> JSONObject(text).optString("token").ifEmpty { null }?.let { Outcome.Paired(it) }
                        ?: Outcome.Failed("Jarvis sent no token.")
                }
            }
        } catch (e: Exception) {
            Outcome.Failed("Couldn't reach ${link.host}: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    /** "Pixel 6": the model, with the maker's name when the model doesn't already say it. Up to 60 characters. */
    fun phoneName(): String {
        val model = Build.MODEL?.trim().orEmpty()
        val maker = Build.MANUFACTURER?.trim().orEmpty()
        val name = when {
            model.isEmpty() -> "Android phone"
            maker.isEmpty() || model.startsWith(maker, ignoreCase = true) || maker.equals("Google", ignoreCase = true) -> model
            else -> "${maker.replaceFirstChar { it.uppercase() }} $model"
        }
        return name.take(60)
    }

    fun http(): OkHttpClient = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()

    /** A host name or address, with an optional port: nothing else may go into the https:// address. */
    private val HOST = Regex("^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\\d{1,5})?$")
    private val CODE = Regex("^\\d{6}$")
}
