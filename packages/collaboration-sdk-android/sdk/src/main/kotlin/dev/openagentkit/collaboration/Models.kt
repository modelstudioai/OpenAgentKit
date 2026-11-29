package dev.openagentkit.collaboration

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class CollaborationException(val code: String, cause: Throwable? = null) : Exception(code, cause)

class DeviceCredentials(
    val deviceId: String,
    val groupId: String,
    val scopes: Set<String>,
    val token: String,
) {
    internal fun json() = obj(
        "deviceId" to deviceId, "groupId" to groupId, "scopes" to JSONArray(scopes), "token" to token,
    )

    internal companion object {
        fun from(data: JSONObject) = DeviceCredentials(
            data.getString("deviceId"), data.getString("groupId"),
            data.getJSONArray("scopes").strings().toSet(), data.getString("token"),
        )
    }
}

interface CredentialStore {
    fun load(): DeviceCredentials?
    fun save(credentials: DeviceCredentials)
    fun clear()
}

/** Store the file in app-private storage. The key alias belongs to the host application. */
class EncryptedCredentialStore(file: File, private val keyAlias: String) : CredentialStore {
    private val storage = AtomicFile(file)

    @Synchronized
    override fun load(): DeviceCredentials? {
        val bytes = try {
            storage.readFully()
        } catch (_: FileNotFoundException) {
            return null
        }
        if (bytes.size < 13) throw CollaborationException("invalid_saved_credentials")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return DeviceCredentials.from(JSONObject(String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)))
    }

    @Synchronized
    override fun save(credentials: DeviceCredentials) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        check(cipher.iv.size == 12)
        storage.writeBytes(cipher.iv + cipher.doFinal(credentials.json().toString().toByteArray(Charsets.UTF_8)))
    }

    @Synchronized
    override fun clear() = storage.delete()

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(keyAlias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }
}

enum class ConnectionState { DISCONNECTED, CONNECTING, ONLINE, RECONNECTING, REJECTED }

data class CollaborationSession(val id: String, val status: String, val version: Long)

data class SessionSnapshot(
    val session: CollaborationSession,
    val items: List<JSONObject>,
    val liveEvents: List<JSONObject>,
)

data class SessionItems(val items: List<JSONObject>, val nextPage: String?)

data class ToolInvocation(
    val id: String,
    val sessionId: String,
    val turnId: String,
    val callId: String,
    val arguments: JSONObject,
)

class ToolDefinition(
    val name: String,
    val description: String,
    val parameters: JSONObject,
    val approval: Boolean = true,
    val connectionBound: Boolean = false,
    val execute: suspend (ToolInvocation) -> JSONObject,
) {
    internal fun json() = obj(
        "name" to name, "description" to description, "parameters" to parameters,
        "approval" to approval, "connectionBound" to connectionBound,
    )
}

/** Keep this directory in app-private storage and limit its retention according to host policy. */
class InvocationJournal(directory: File) {
    private val directory = directory.canonicalFile

    @Synchronized
    internal fun get(id: String): JSONObject? = try {
        JSONObject(String(file(id).readFully(), Charsets.UTF_8))
    } catch (_: FileNotFoundException) {
        null
    }

    @Synchronized
    internal fun tryStart(id: String): Boolean {
        if (get(id) != null) return false
        file(id).writeBytes(obj("started" to true).toString().toByteArray(Charsets.UTF_8))
        return true
    }

    @Synchronized
    internal fun complete(id: String, frame: JSONObject) {
        file(id).writeBytes(frame.toString().toByteArray(Charsets.UTF_8))
    }

    private fun file(id: String): AtomicFile {
        if (runCatching { UUID.fromString(id).toString() }.getOrNull() != id) {
            throw CollaborationException("invalid_invocation")
        }
        return AtomicFile(File(directory, "$id.json"))
    }
}

internal fun obj(vararg entries: Pair<String, Any?>) = JSONObject().apply {
    for ((name, value) in entries) put(name, value)
}

internal fun JSONArray.objects() = List(length()) { getJSONObject(it) }
internal fun JSONArray.strings() = List(length()) { getString(it) }
internal fun JSONObject.stringOrNull(name: String) = if (isNull(name)) null else getString(name)
internal fun JSONObject.eventId() = stringOrNull("event_id") ?: optJSONObject("event")?.stringOrNull("id") ?: stringOrNull("id")
internal fun JSONObject.session() = CollaborationSession(getString("id"), optString("status", if (isNull("remoteId")) "draft" else "active"), optLong("version"))

private fun AtomicFile.writeBytes(bytes: ByteArray) {
    val stream = startWrite()
    try {
        stream.write(bytes)
        finishWrite(stream)
    } catch (error: Exception) {
        failWrite(stream)
        throw error
    }
}
