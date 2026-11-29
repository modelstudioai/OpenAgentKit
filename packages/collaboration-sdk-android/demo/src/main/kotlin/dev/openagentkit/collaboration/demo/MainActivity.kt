package dev.openagentkit.collaboration.demo

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import dev.openagentkit.collaboration.CollaborationClient
import dev.openagentkit.collaboration.CollaborationException
import dev.openagentkit.collaboration.ConnectionState
import dev.openagentkit.collaboration.SessionSnapshot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import java.util.UUID

class MainActivity : Activity() {
    private val demo get() = application as DemoApplication
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val viewSettings by lazy { getSharedPreferences("demo_view", MODE_PRIVATE) }
    private lateinit var endpoint: EditText
    private lateinit var pairingCode: EditText
    private lateinit var pair: Button
    private lateinit var reset: Button
    private lateinit var folderButton: Button
    private lateinit var removeFolder: Button
    private lateinit var background: Button
    private lateinit var credentialStatus: TextView
    private lateinit var folderStatus: TextView
    private lateinit var error: TextView
    private lateinit var sessions: LinearLayout
    private lateinit var messages: LinearLayout
    private lateinit var sessionTitle: TextView
    private lateinit var composer: EditText
    private var selected: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val scroll = ScrollView(this).apply { setBackgroundColor(Color.rgb(246, 248, 252)); isFillViewport = true }
        val body = column().apply { setPadding(dp(20), dp(12), dp(20), dp(20)) }
        scroll.addView(body)
        scroll.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            }
            insets
        }
        setContentView(scroll)
        if (Build.VERSION.SDK_INT >= 30) {
            val appearance = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(appearance, appearance)
        }
        body.addView(label("OpenAgentKit", 27, bold = true))
        credentialStatus = label("等待配对", 14)
        body.addView(credentialStatus)
        error = label("", 14).apply { setTextColor(Color.rgb(165, 38, 38)); visibility = View.GONE }
        body.addView(error)

        val connection = card(body, "协同中心")
        endpoint = field("HTTPS 中心地址").apply {
            setSingleLine()
            setText(demo.endpoint)
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
        }
        connection.addView(endpoint)
        pairingCode = field("一次性配对码").apply { setSingleLine() }
        connection.addView(pairingCode)
        pair = button("配对") {
            run {
                val client = demo.connect(endpoint.text.toString())
                client.pair(pairingCode.text.toString(), "Android 文件端")
                pairingCode.text.clear()
                hideKeyboard()
                refreshSessions(client)
            }
        }
        reset = button("清除设备凭证") {
            run {
                if (demo.toolsActive.value) throw CollaborationException("stop_tools_before_reset")
                client().forgetDevice()
                selected = null
                sessionTitle.text = "选择一个会话"
                sessions.removeAllViews()
            }
        }
        reset.isEnabled = false
        connection.addView(row(pair, reset))

        val tools = card(body, "文件工具")
        folderStatus = label("", 14)
        tools.addView(folderStatus)
        folderButton = button("选择文件夹") {
            @Suppress("DEPRECATION")
            startActivityForResult(
                Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
                ), FOLDER,
            )
        }
        removeFolder = button("移除授权") { run { demo.releaseFolder() } }
        tools.addView(row(folderButton, removeFolder))
        background = button("开启后台工具") { toggleTools() }
        tools.addView(background)

        val chat = card(body, "会话")
        chat.addView(row(button("刷新会话") { run { refreshSessions(client()) } }, button("新建会话") {
            run {
                val client = client()
                val id = client.createSession().id
                openSession(client, id)
                refreshSessions(client)
            }
        }))
        sessions = column()
        chat.addView(sessions)
        sessionTitle = label("选择一个会话", 14)
        chat.addView(sessionTitle)
        messages = column()
        chat.addView(messages)
        composer = field("发送消息").apply { maxLines = 4 }
        chat.addView(composer)
        chat.addView(button("发送") {
            run {
                val id = selected ?: throw CollaborationException("choose_session_first")
                val text = composer.text.toString().trim()
                if (text.isEmpty()) return@run
                val client = client()
                val commandId = UUID.randomUUID().toString()
                try {
                    client.sendMessage(id, commandId, text)
                    composer.text.clear()
                    hideKeyboard()
                } catch (failure: CollaborationException) {
                    val state = runCatching { client.getCommand(id, commandId) }.getOrNull()
                    if (state == "accepted" || state == "sending" || state == "pending") composer.text.clear()
                    throw if (state == null) failure else CollaborationException("command_$state")
                }
            }
        })
        observe()
    }

    private fun observe() {
        scope.launch {
            demo.client.collectLatest { client ->
                if (client == null) return@collectLatest
                launch {
                    client.currentDevice.collect { device ->
                        pair.isEnabled = device == null
                        pairingCode.isEnabled = device == null
                        endpoint.isEnabled = device == null
                        if (device != null && "chat" in device.scopes) {
                            viewSettings.getString("session:${device.deviceId}", null)?.let { openSession(client, it) }
                            runCatching { refreshSessions(client) }.onFailure(demo::report)
                        }
                        updateTools()
                    }
                }
                launch {
                    client.connectionState.collect { state ->
                        credentialStatus.text = when (state) {
                            ConnectionState.ONLINE -> "中心在线"
                            ConnectionState.CONNECTING -> "正在连接"
                            ConnectionState.RECONNECTING -> "中心离线，正在重连"
                            ConnectionState.REJECTED -> "设备凭证已失效"
                            ConnectionState.DISCONNECTED -> "等待配对"
                        }
                        updateTools()
                    }
                }
                launch { client.currentSession.collect(::display) }
                launch { client.lastError.collect { if (it != null) demo.message.value = it } }
            }
        }
        scope.launch { demo.folder.collect { updateTools() } }
        scope.launch { demo.toolsActive.collect { updateTools() } }
        scope.launch {
            demo.message.collect { message ->
                error.text = message.orEmpty()
                error.visibility = if (message.isNullOrBlank()) View.GONE else View.VISIBLE
            }
        }
    }

    private fun updateTools() {
        val folder = demo.folder.value
        val running = demo.toolsActive.value
        val online = demo.client.value?.connectionState?.value == ConnectionState.ONLINE
        folderStatus.text = "${demo.folderName(folder)} · " + when {
            running && online -> "后台在线"
            running -> "等待中心重连"
            else -> "后台工具关闭"
        }
        folderButton.isEnabled = !running
        removeFolder.isEnabled = !running && folder != null
        reset.isEnabled = !running && demo.client.value?.currentDevice?.value != null
        background.text = if (running) "停止后台工具" else "开启后台工具"
        background.isEnabled = running ||
            (folder != null && demo.client.value?.currentDevice?.value?.scopes?.contains("tools") == true)
    }

    private fun toggleTools() {
        if (demo.toolsActive.value) {
            stopService(Intent(this, ToolService::class.java))
            return
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATIONS)
        } else {
            startForegroundService(Intent(this, ToolService::class.java))
        }
    }

    @Deprecated("Android document picker result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == FOLDER && resultCode == RESULT_OK) {
            val uri = data?.data ?: return
            run { demo.selectFolder(uri, data.flags) }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == NOTIFICATIONS) {
            if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                startForegroundService(Intent(this, ToolService::class.java))
            } else {
                Toast.makeText(this, "请允许通知，以便在后台查看和停止文件工具。", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun client() = demo.client.value ?: throw CollaborationException("device_not_paired")

    private suspend fun refreshSessions(client: CollaborationClient) {
        val records = client.listSessions()
        sessions.removeAllViews()
        if (records.isEmpty()) sessions.addView(label("暂无会话", 14))
        for (record in records) {
            sessions.addView(button("打开 ${record.id.take(8)}") { openSession(client, record.id) })
        }
    }

    private fun openSession(client: CollaborationClient, id: String) {
        selected = id
        client.currentDevice.value?.let {
            viewSettings.edit().putString("session:${it.deviceId}", id).apply()
        }
        sessionTitle.text = "Session ${id.take(8)}"
        client.selectSession(id)
    }

    private fun display(snapshot: SessionSnapshot?) {
        messages.removeAllViews()
        if (snapshot == null) return
        for (item in snapshot.items) {
            val text = item.optJSONArray("content")?.let { content ->
                List(content.length()) { content.optJSONObject(it)?.optString("text").orEmpty() }.joinToString("")
            }.orEmpty()
            if (text.isNotBlank()) {
                val author = if (item.optString("role") == "user") "你" else "Agent"
                messages.addView(label("$author · $text", 15).apply { setPadding(0, dp(7), 0, dp(7)) })
            }
        }
        val live = snapshot.liveEvents.joinToString("") { it.optJSONObject("delta")?.optJSONObject("content")?.optString("text").orEmpty() }
        if (live.isNotBlank()) messages.addView(label("Agent · $live", 15))
    }

    private fun run(operation: suspend () -> Unit) {
        scope.launch {
            demo.message.value = null
            runCatching { operation() }.onFailure(demo::report)
        }
    }

    private fun hideKeyboard() {
        getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(composer.windowToken, 0)
        currentFocus?.clearFocus()
    }

    private fun card(parent: LinearLayout, title: String) = column().apply {
        background = GradientDrawable().apply { setColor(Color.WHITE); cornerRadius = dp(16).toFloat() }
        setPadding(dp(14), dp(10), dp(14), dp(10))
        addView(label(title, 18, bold = true))
        parent.addView(this, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(14) })
    }

    private fun row(first: View, second: View) = LinearLayout(this).apply {
        addView(first, LinearLayout.LayoutParams(0, -2, 1f))
        addView(second, LinearLayout.LayoutParams(0, -2, 1f))
    }

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

    private fun label(value: String, size: Int, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(Color.rgb(26, 35, 51))
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    private fun field(placeholder: String) = EditText(this).apply { hint = placeholder; textSize = 15f }

    private fun button(title: String, action: () -> Unit) = Button(this).apply {
        text = title
        isAllCaps = false
        setOnClickListener { action() }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private companion object {
        const val FOLDER = 1
        const val NOTIFICATIONS = 2
    }
}
