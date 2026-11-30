package com.kxko.dailybriefing

import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Registers this installation's FCM token with the existing project notification service. */
object DeviceRegistration {
    private const val ENDPOINT = "https://ggewdpazpeoielbqrcgm.supabase.co/functions/v1/register-device"

    /** Called by the trusted V2 page after sign-in or session refresh. */
    fun registerSession(context: Context, accessToken: String, apiKey: String) {
        // The deployed register-device function is installation-scoped and uses the
        // service-side registration endpoint; it does not require user credentials.
        FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
            register(context.applicationContext, token)
        }
    }

    /** Called at startup and whenever Firebase rotates the FCM token. */
    fun register(context: Context, token: String) {
        if (token.isBlank()) return
        thread(name = "kxko-device-register") {
            var connection: HttpURLConnection? = null
            try {
                connection = (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    setRequestProperty("Content-Type", "application/json")
                    connectTimeout = 15000
                    readTimeout = 15000
                    doOutput = true
                }
                val body = JSONObject().put("token", token).toString()
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                println("KXKO DEVICE REGISTRATION: HTTP ${connection.responseCode}")
            } catch (error: Exception) {
                println("KXKO DEVICE REGISTRATION ERROR: ${error.message}")
            } finally {
                connection?.disconnect()
            }
        }
    }

    /** Keep the installation registered: Kxko alerts are device-level, not web-session alerts. */
    fun unregisterSession(context: Context, accessToken: String, apiKey: String) {
        // The deployed registration endpoint intentionally has no DELETE operation.
    }
}
