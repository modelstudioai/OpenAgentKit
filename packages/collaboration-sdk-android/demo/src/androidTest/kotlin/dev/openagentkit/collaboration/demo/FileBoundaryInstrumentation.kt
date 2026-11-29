package dev.openagentkit.collaboration.demo

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import dev.openagentkit.collaboration.CollaborationException
import dev.openagentkit.collaboration.ToolInvocation
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.util.UUID

class FileBoundaryInstrumentation : Instrumentation() {
    private lateinit var arguments: Bundle

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        this.arguments = arguments
        start()
    }

    override fun onStart() {
        val results = mutableListOf<String>()
        try {
            runBlocking { verifyBoundaries(results) }
            finish(Activity.RESULT_OK, Bundle().apply { putString("stream", results.joinToString("\n", "\n", "\n")) })
        } catch (failure: Exception) {
            finish(Activity.RESULT_CANCELED, Bundle().apply {
                putString("stream", results.joinToString("\n", "\n", "\n") + failure.stackTraceToString())
            })
        }
    }

    private suspend fun verifyBoundaries(results: MutableList<String>) {
        val resolver = targetContext.contentResolver
        val tree = Uri.parse(requireNotNull(arguments.getString("tree")) { "Supply the test folder's document tree URI" })
        require(DocumentsContract.getTreeDocumentId(tree) == "primary:Documents/AgentBoundary") {
            "This test revokes only the dedicated AgentBoundary folder"
        }
        val original = resolver.persistedUriPermissions.single { it.uri == tree }
        check(original.isReadPermission && original.isWritePermission) { "Grant read and write access to AgentBoundary first" }

        val tools = FileTools(resolver, tree) { true }.definitions().associateBy { it.name }
        suspend fun invoke(tool: String, path: String? = null, text: String? = null): JSONObject {
            val args = JSONObject().apply {
                if (path != null) put("path", path)
                if (text != null) put("text", text)
            }
            val id = UUID.randomUUID().toString()
            return tools.getValue(tool).execute(ToolInvocation(id, id, id, id, args))
        }

        suspend fun expectRejected(label: String, code: String, run: suspend () -> JSONObject) {
            val failure = runCatching { run() }.exceptionOrNull()
            check(failure is CollaborationException && failure.code == code) { "$label: expected $code, got $failure" }
            results += "PASS $label ($code)"
        }

        suspend fun assertMissing(path: String) {
            val entries = invoke("list_files").getJSONArray("entries")
            check((0 until entries.length()).none { entries.getJSONObject(it).getString("name") == path })
        }

        check(invoke("read_text", "inside.txt").getString("text") == "Android boundary fixture\n")
        results += "PASS authorized local read"
        check(invoke("read_text", "limit.txt").getString("text").length == 16_000)
        results += "PASS read at 16000 UTF-8 bytes"

        for (path in listOf("../boundary-sibling.txt", "/Documents/boundary-sibling.txt", "sub/../inside.txt", "sub\\inside.txt")) {
            expectRejected("reject read $path", "invalid_relative_path") { invoke("read_text", path) }
        }
        expectRejected("reject parent write", "invalid_relative_path") {
            invoke("write_text", "../blocked-escape.txt", "blocked")
        }
        expectRejected("reject oversized read", "text_file_too_large") { invoke("read_text", "oversized.txt") }
        expectRejected("reject oversized multibyte write", "text_file_too_large") {
            invoke("write_text", "blocked-size.txt", "界".repeat(5_334))
        }
        assertMissing("blocked-size.txt")

        resolver.releasePersistableUriPermission(tree, Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        val readOnly = resolver.persistedUriPermissions.single { it.uri == tree }
        check(readOnly.isReadPermission && !readOnly.isWritePermission)
        check(invoke("read_text", "inside.txt").getString("text") == "Android boundary fixture\n")
        expectRejected("reject write after revoking write grant", "folder_read_only") {
            invoke("write_text", "blocked-readonly.txt", "blocked")
        }
        assertMissing("blocked-readonly.txt")

        resolver.releasePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        check(resolver.persistedUriPermissions.none { it.uri == tree })
        expectRejected("reject list after revoking directory grant", "folder_permission_revoked") { invoke("list_files") }
        expectRejected("reject read after revoking directory grant", "folder_permission_revoked") {
            invoke("read_text", "inside.txt")
        }
        expectRejected("reject write after revoking directory grant", "folder_permission_revoked") {
            invoke("write_text", "blocked-revoked.txt", "blocked")
        }
    }
}
