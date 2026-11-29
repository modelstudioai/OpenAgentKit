package dev.openagentkit.collaboration.demo

import android.app.Application
import android.content.Intent
import android.net.Uri
import dev.openagentkit.collaboration.CollaborationClient
import dev.openagentkit.collaboration.CollaborationException
import dev.openagentkit.collaboration.EncryptedCredentialStore
import dev.openagentkit.collaboration.InvocationJournal
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File
import java.security.MessageDigest

internal class DemoApplication : Application() {
    private val settings by lazy { getSharedPreferences("collaboration_demo", MODE_PRIVATE) }
    private val updates = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val folder = MutableStateFlow<Uri?>(null)
    val toolsActive = MutableStateFlow(false)
    val message = MutableStateFlow<String?>(null)
    val client = MutableStateFlow<CollaborationClient?>(null)

    val defaultEndpoint get() = if (BuildConfig.DEBUG) "http://10.0.2.2:8793" else ""
    var endpoint: String = ""
        private set

    override fun onCreate() {
        super.onCreate()
        endpoint = settings.getString("endpoint", defaultEndpoint) ?: defaultEndpoint
        folder.value = settings.getString("folder", null)?.let(Uri::parse)
        val savedEndpoint = endpoint
        if (savedEndpoint.isNotEmpty()) scope.launch { runCatching { connect(savedEndpoint) }.onFailure(::report) }
    }

    suspend fun connect(url: String): CollaborationClient = updates.withLock {
        val value = url.trim().trimEnd('/')
        client.value?.let {
            if (endpoint == value) return@withLock it
            if (toolsActive.value) throw CollaborationException("stop_tools_before_changing_center")
        }
        val hash = MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }
        val next = CollaborationClient(
            value,
            EncryptedCredentialStore(File(filesDir, "devices/$hash"), "collaboration:$hash"),
            InvocationJournal(File(filesDir, "invocation-journal")),
            allowInsecureLocal = BuildConfig.DEBUG,
        )
        try {
            next.restore()
        } catch (failure: Exception) {
            next.close()
            throw failure
        }
        client.value?.close()
        endpoint = value
        settings.edit().putString("endpoint", value).apply()
        client.value = next
        next
    }

    fun selectFolder(uri: Uri, flags: Int) {
        check(!toolsActive.value)
        val permission = flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        if (permission and Intent.FLAG_GRANT_READ_URI_PERMISSION == 0) {
            throw CollaborationException("folder_read_permission_required")
        }
        contentResolver.takePersistableUriPermission(uri, permission)
        if (folder.value != uri) releaseFolder()
        folder.value = uri
        settings.edit().putString("folder", uri.toString()).apply()
    }

    fun releaseFolder() {
        check(!toolsActive.value)
        val grant = contentResolver.persistedUriPermissions.firstOrNull { it.uri == folder.value }
        if (grant != null) {
            val flags = (if (grant.isReadPermission) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or
                (if (grant.isWritePermission) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
            if (flags != 0) contentResolver.releasePersistableUriPermission(grant.uri, flags)
        }
        folder.value = null
        settings.edit().remove("folder").apply()
    }

    fun folderName(uri: Uri?): String = uri?.let {
        android.provider.DocumentsContract.getTreeDocumentId(it).substringAfterLast('/').substringAfterLast(':')
    } ?: "未授权文件夹"

    fun enableTools(enabled: Boolean) {
        toolsActive.value = enabled
        scope.launch {
            try {
                updates.withLock {
                    val current = client.value ?: throw CollaborationException("device_not_paired")
                    if (toolsActive.value) {
                        val granted = folder.value ?: throw CollaborationException("folder_permission_revoked")
                        val permission = contentResolver.persistedUriPermissions.firstOrNull { it.uri == granted }
                        if (permission?.isReadPermission != true) throw CollaborationException("folder_permission_revoked")
                        val definitions = FileTools(contentResolver, granted) { toolsActive.value && folder.value == granted }
                            .definitions().filter { !it.approval || permission.isWritePermission }
                        current.replaceTools(definitions)
                        current.reconnect()
                    } else {
                        current.replaceTools(emptyList())
                    }
                }
            } catch (error: Exception) {
                report(error)
                if (toolsActive.value) stopService(Intent(this@DemoApplication, ToolService::class.java))
            }
        }
    }

    fun report(failure: Throwable) {
        message.value = (failure as? CollaborationException)?.code ?: failure.message ?: "操作失败"
    }
}
