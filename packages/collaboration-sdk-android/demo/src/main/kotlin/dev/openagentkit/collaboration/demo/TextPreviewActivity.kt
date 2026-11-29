package dev.openagentkit.collaboration.demo

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.OpenableColumns
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Read-only viewer for a document the user opens from the system Files app. */
class TextPreviewActivity : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val document = intent.data
        if (intent.action != Intent.ACTION_VIEW || document?.scheme != "content" ||
            intent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION == 0
        ) {
            finish()
            return
        }
        val title = TextView(this).apply { textSize = 22f }
        val preview = TextView(this).apply { textSize = 16f; setTextIsSelectable(true) }
        val gap = (resources.displayMetrics.density * 20).toInt()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(gap, gap * 2, gap, gap)
            addView(title)
            addView(preview.apply { setPadding(0, gap, 0, 0) })
        }
        setContentView(ScrollView(this).apply { addView(content) })
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val name = contentResolver.query(document, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                        ?.use { if (it.moveToFirst()) it.getString(0) else null }
                    (name ?: "文本预览") to readUtf8(contentResolver, document)
                }
            }
            result.onSuccess { (name, text) ->
                title.text = name
                preview.text = text
            }.onFailure {
                title.text = "无法预览"
                preview.text = "请检查文件的读取权限、大小和 UTF-8 格式。"
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
