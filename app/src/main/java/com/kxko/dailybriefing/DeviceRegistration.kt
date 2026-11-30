package com.kxko.dailybriefing

import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Registers this installation for owner-scoped Kxko push notifications. */
object DeviceRegistration {
    private const val ENDPOINT = "https://ggewdpazpeoielbqrcgm.supabase.co/functions/v1/register-kxko-device"
    private const val PREFS = "kxko_phone_push"
    private const val ACCESS_TOKEN = "access_token"
    private const val API_KEY = "api_key"

    /** Called by the trusted V2 page after sign-in or session refresh. */
    fun registerSession(context: Context, accessToken: String, apiKey: String) {
        if (accessToken.isBlank() || apiKey.isBlank()) return
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(ACCESS_TOKEN, accessToken)
            .putString(API_KEY, apiKey)
            .apply()

        FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
            register(context.applicationContext, token)
        }
    }

    /** Called at startup and whenever Firebase rotates the FCM token. */
    fun register(context: Context, token: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val accessToken = prefs.getString(ACCESS_TOKEN, null).orEmpty()
        val apiKey = prefs.getString(API_KEY, null).orEmpty()
        if (accessToken.isBlank() || apiKey.isBlank() || token.isBlank()) return

        thread(name = "kxko-device-register") {
            var connection: HttpURLConnection? = null
            try {
                connection = (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("apikey", apiKey)
                    setRequestProperty("Authorization", "Bearer $accessToken")
                    connectTimeout = 15000
                    readTimeout = 15000
                    doOutput = true
                }
                val body = JSONObject().put("token", token).toString()
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val code = connection.responseCode
                println("KXKO DEVICE REGISTRATION: HTTP $code")
            } catch (error: Exception) {
                println("KXKO DEVICE REGISTRATION ERROR: ${error.message}")
            } finally {
                connection?.disconnect()
            }
        }
    }

    /** Called by V2 before its local session is cleared on sign-out. */
    fun unregisterSession(context: Context, accessToken: String, apiKey: String) {
        if (accessToken.isNotBlank() && apiKey.isNotBlank()) {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                thread(name = "kxko-device-unregister") {
                    var connection: HttpURLConnection? = null
                    try {
                        connection = (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
                            requestMethod = "DELETE"
                            setRequestProperty("apikey", apiKey)
                            setRequestProperty("Authorization", "Bearer $accessToken")
                            setRequestProperty("x-phone-token", token)
                            connectTimeout = 15000
                            readTimeout = 15000
                        }
                        println("KXKO DEVICE UNREGISTRATION: HTTP ${connection.responseCode}")
                    } catch (error: Exception) {
                        println("KXKO DEVICE UNREGISTRATION ERROR: ${error.message}")
                    } finally {
                        connection?.disconnect()
                    }
                }
            }
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }
}
