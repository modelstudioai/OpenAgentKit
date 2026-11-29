package dev.openagentkit.collaboration.demo

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import dev.openagentkit.collaboration.CollaborationException
import dev.openagentkit.collaboration.ToolDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

internal class FileTools(
    private val resolver: ContentResolver,
    private val tree: Uri,
    private val enabled: () -> Boolean,
) {
    private data class Entry(val id: String, val name: String, val mime: String) {
        val directory get() = mime == Document.MIME_TYPE_DIR
    }

    private val treeId = DocumentsContract.getTreeDocumentId(tree)

    fun definitions(): List<ToolDefinition> {
        val pathProperty = json("type" to "string", "maxLength" to 400)
        val outputText = json("type" to "string", "maxLength" to MAX_TEXT_BYTES)
        return listOf(
            ToolDefinition(
                "list_files", "列出 Android 授权目录中的文件和文件夹",
                schema(json("path" to pathProperty)),
                approval = false,
            ) { invocation ->
                authorize()
                val path = invocation.arguments.optString("path")
                val directory = walk(segments(path, allowRoot = true))
                val entries = children(directory)
                json("entries" to JSONArray(entries.map {
                    json("name" to it.name, "directory" to it.directory, "mime" to it.mime)
                }))
            },
            ToolDefinition(
                "read_text", "读取 Android 授权目录中的 UTF-8 .txt 或 .md 文件",
                schema(json("path" to pathProperty), "path"),
                approval = false,
            ) { invocation ->
                authorize()
                val path = invocation.arguments.getString("path")
                val names = textPath(path)
                val entry = children(walk(names.dropLast(1))).firstOrNull { it.name == names.last() && !it.directory }
                    ?: throw CollaborationException("file_not_found")
                json("path" to path, "text" to readUtf8(resolver, uri(entry.id)))
            },
            ToolDefinition(
                "write_text", "在 Android 授权目录新建 UTF-8 .txt 或 .md 文件。需要审批。同名文件保持原样",
                schema(json("path" to pathProperty, "text" to outputText), "path", "text"),
                approval = true,
                connectionBound = true,
            ) { invocation ->
                authorize(write = true)
                val path = invocation.arguments.getString("path")
                val value = invocation.arguments.getString("text")
                write(path, value)
            },
        )
    }

    private fun authorize(write: Boolean = false) {
        if (!enabled()) throw CollaborationException("background_tools_disabled")
        val permission = resolver.persistedUriPermissions.firstOrNull { it.uri == tree }
        if (permission?.isReadPermission != true) throw CollaborationException("folder_permission_revoked")
        if (write && !permission.isWritePermission) throw CollaborationException("folder_read_only")
    }

    private fun segments(path: String, allowRoot: Boolean = false): List<String> {
        if (allowRoot && path.isEmpty()) return emptyList()
        val parts = path.split('/')
        if (path.length > 400 || parts.size > 16 || parts.any {
                it.isBlank() || it == "." || it == ".." || it.length > 160 ||
                    '\\' in it || it.any(Char::isISOControl)
            }) {
            throw CollaborationException("invalid_relative_path")
        }
        return parts
    }

    private fun textPath(path: String): List<String> {
        val names = segments(path)
        if (names.last().substringAfterLast('.', "").lowercase() !in setOf("txt", "md")) {
            throw CollaborationException("unsupported_file_type")
        }
        return names
    }

    private fun uri(id: String) = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    private fun walk(names: List<String>): String = names.fold(treeId) { directory, name ->
        children(directory).firstOrNull { it.name == name && it.directory }?.id
            ?: throw CollaborationException("folder_not_found")
    }

    private fun children(parentId: String): List<Entry> {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId)
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
        val cursor = resolver.query(children, columns, null, null, null)
            ?: throw CollaborationException("folder_unavailable")
        return cursor.use {
            val result = mutableListOf<Entry>()
            while (it.moveToNext()) {
                if (result.size >= 100) throw CollaborationException("too_many_directory_entries")
                result.add(Entry(it.getString(0), it.getString(1), it.getString(2)))
            }
            result.sortedBy { entry -> entry.name }
        }
    }

    private fun write(path: String, content: String): JSONObject {
        val names = textPath(path)
        val name = names.last()
        val bytes = content.toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_TEXT_BYTES) throw CollaborationException("text_file_too_large")
        val parent = walk(names.dropLast(1))
        if (children(parent).any { it.name == name }) throw CollaborationException("file_already_exists")
        val mime = if (name.endsWith(".md", ignoreCase = true)) "text/markdown" else "text/plain"
        val file = DocumentsContract.createDocument(resolver, uri(parent), mime, name)
            ?: throw CollaborationException("file_create_failed")
        try {
            if (displayName(file) != name) throw CollaborationException("file_already_exists")
            val stream = resolver.openOutputStream(file, "wt") ?: throw CollaborationException("file_unwritable")
            stream.use { it.write(bytes) }
            if (readUtf8(resolver, file) != content) throw CollaborationException("file_verification_failed")
            return json("path" to path, "bytes" to bytes.size)
        } catch (failure: Exception) {
            val removed = runCatching { DocumentsContract.deleteDocument(resolver, file) }.getOrDefault(false)
            if (!removed) throw CollaborationException("write_outcome_unknown", failure)
            throw failure
        }
    }

    private fun displayName(file: Uri): String? =
        resolver.query(file, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }

    private companion object {
        fun schema(properties: JSONObject, vararg required: String) = json(
            "type" to "object", "properties" to properties,
            "required" to JSONArray(required.toList()), "additionalProperties" to false,
        )
    }
}

private fun json(vararg pairs: Pair<String, Any>) = JSONObject().apply {
    for ((key, value) in pairs) put(key, value)
}

private const val MAX_TEXT_BYTES = 16_000

internal fun readUtf8(resolver: ContentResolver, file: Uri): String {
    val data = resolver.openInputStream(file)?.use { stream ->
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (true) {
            val count = stream.read(buffer)
            if (count < 0) break
            if (output.size() + count > MAX_TEXT_BYTES) throw CollaborationException("text_file_too_large")
            output.write(buffer, 0, count)
        }
        output.toByteArray()
    } ?: throw CollaborationException("file_unreadable")
    return try {
        Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(data)).toString()
    } catch (_: java.nio.charset.CharacterCodingException) {
        throw CollaborationException("invalid_utf8")
    }
}

