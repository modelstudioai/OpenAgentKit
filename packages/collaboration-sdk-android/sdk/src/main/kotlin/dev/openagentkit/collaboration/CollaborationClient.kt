package dev.openagentkit.collaboration

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

class CollaborationClient(
    endpoint: String,
    private val credentials: CredentialStore,
    private val journal: InvocationJournal,
    allowInsecureLocal: Boolean = false,
) : AutoCloseable {
    private val base = endpoint.toHttpUrl().also {
        require(it.encodedPath == "/" && it.query == null && it.fragment == null)
        require(it.username.isEmpty() && it.password.isEmpty())
        require(it.isHttps || (allowInsecureLocal && it.host in setOf("127.0.0.1", "10.0.2.2")))
    }
    private val transport = OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .callTimeout(15, TimeUnit.SECONDS).pingInterval(8, TimeUnit.SECONDS).build()
    private val readTransport = transport.newBuilder().retryOnConnectionFailure(true).build()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lifecycle = Any()
    private val identityLock = Mutex()
    private val toolLock = Mutex()
    private val invocationLock = Mutex()
    private val link = MutableStateFlow<RuntimeSocket?>(null)
    private val selection = MutableStateFlow<String?>(null)
    private val device = MutableStateFlow<DeviceCredentials?>(null)
    private val status = MutableStateFlow(ConnectionState.DISCONNECTED)
    private val error = MutableStateFlow<String?>(null)
    private val session = MutableStateFlow<SessionSnapshot?>(null)
    private val refresh = Channel<Unit>(Channel.CONFLATED)
    private val sessionLock = Any()
    private val live = mutableListOf<JSONObject>()
    private var historyIds = emptySet<String>()
    private var worker: Job? = null
    private var closed = false
    private var registry = emptyMap<String, ToolDefinition>()

    val currentDevice = device.asStateFlow()
    val connectionState = status.asStateFlow()
    val lastError = error.asStateFlow()
    val currentSession = session.asStateFlow()

    init {
        scope.launch { manageSubscription() }
        scope.launch {
            for (notification in refresh) {
                val current = selection.value ?: continue
                val socket = link.value ?: continue
                try {
                    val details = sessionDetails(current)
                    val items = history(current)
                    synchronized(sessionLock) {
                        if (selection.value == current && link.value === socket) {
                            historyIds = items.filter { it.optString("status") != "in_progress" }
                                .mapNotNull { it.eventId() }.toSet()
                            live.removeAll { it.eventId() in historyIds }
                            session.value = SessionSnapshot(details, items, live.toList())
                        }
                    }
                } catch (failure: CancellationException) {
                    throw failure
                } catch (failure: Exception) {
                    if (link.value === socket) error.value = (failure as? CollaborationException)?.code ?: "invalid_session"
                }
            }
        }
    }

    /** Consume one invitation, persist its device credential and start the runtime connection. */
    suspend fun pair(code: String, label: String): DeviceCredentials = withContext(Dispatchers.IO) {
        identityLock.withLock {
            check(device.value == null) { "Clear the current credential before pairing again" }
            val paired = DeviceCredentials.from(
                request("v1/pair", obj("code" to code.trim(), "label" to label), false) as JSONObject,
            )
            credentials.save(paired)
            attach(paired)
            paired
        }
    }

    suspend fun restore(): Boolean = withContext(Dispatchers.IO) {
        identityLock.withLock {
            val saved = credentials.load() ?: return@withLock false
            attach(saved)
            true
        }
    }

    fun reconnect() {
        val saved = device.value ?: return
        synchronized(lifecycle) {
            if (worker?.isActive == true) return
            attach(saved)
        }
    }

    fun disconnect() {
        synchronized(lifecycle) {
            worker?.cancel()
            worker = null
            link.getAndUpdate { null }?.close()
            status.value = ConnectionState.DISCONNECTED
        }
    }

    suspend fun forgetDevice() = withContext(Dispatchers.IO) {
        identityLock.withLock {
            disconnect()
            credentials.clear()
            toolLock.withLock { registry = emptyMap() }
            device.value = null
            selectSession(null)
        }
    }

    suspend fun listSessions(): List<CollaborationSession> =
        (request("v1/sessions") as JSONArray).objects().map { it.session() }

    suspend fun createSession(): CollaborationSession = (request("v1/sessions", JSONObject()) as JSONObject).session()

    suspend fun sessionDetails(id: String): CollaborationSession = (request(sessionPath(id)) as JSONObject).session()

    suspend fun listItems(id: String, page: String? = null): SessionItems {
        val url = base.newBuilder().addPathSegments("${sessionPath(id)}/items")
            .addQueryParameter("limit", "50").apply { if (page != null) addQueryParameter("page", page) }.build()
        val value = requestUrl(url, null, true) as JSONObject
        return SessionItems(value.getJSONArray("data").objects(), value.stringOrNull("next_page"))
    }

    fun selectSession(id: String?) {
        id?.let(::sessionPath)
        synchronized(sessionLock) {
            if (selection.value == id) return
            live.clear()
            historyIds = emptySet()
            session.value = null
            selection.value = id
        }
    }

    suspend fun sendMessage(sessionId: String, commandId: String, text: String) {
        request("${sessionPath(sessionId)}/messages", obj("commandId" to commandId, "text" to text))
    }

    suspend fun cancelTurn(sessionId: String, commandId: String) {
        request("${sessionPath(sessionId)}/cancel", obj("commandId" to commandId))
    }

    suspend fun getCommand(sessionId: String, commandId: String): String {
        val url = base.newBuilder().addPathSegments("${sessionPath(sessionId)}/commands").addPathSegment(commandId).build()
        return (requestUrl(url, null, true) as JSONObject).getString("status")
    }

    /** Replaces this device's full tool list. The SDK re-registers it after reconnecting. */
    suspend fun replaceTools(tools: List<ToolDefinition>) = toolLock.withLock {
        require(tools.size <= 25 && tools.map { it.name }.toSet().size == tools.size)
        val old = registry
        registry = tools.associateBy { it.name }
        try {
            link.value?.let { register(it, registry.values) }
        } catch (failure: CollaborationException) {
            // An uncertain transport outcome is resolved when the next connection registers the desired list.
            if (failure.code !in setOf("connection_closed", "runtime_timeout", "device_connection_rejected")) {
                registry = old
                throw failure
            }
        }
    }

    override fun close() {
        synchronized(lifecycle) {
            if (closed) return
            closed = true
            disconnect()
            scope.cancel()
            transport.dispatcher.cancelAll()
            transport.connectionPool.evictAll()
        }
    }

    private fun attach(saved: DeviceCredentials) = synchronized(lifecycle) {
        check(!closed)
        if (worker?.isActive == true && device.value?.deviceId == saved.deviceId) return@synchronized
        disconnect()
        device.value = saved
        status.value = ConnectionState.CONNECTING
        worker = scope.launch(start = CoroutineStart.LAZY) { runConnection(saved) }.also { it.start() }
    }

    private suspend fun runConnection(saved: DeviceCredentials) {
        var backoff = 250L
        while (true) {
            val socket = RuntimeSocket(transport, Request.Builder().url(base.resolve("/v1/runtime")!!).build())
            try {
                val ready = socket.send(obj("type" to "authenticate", "token" to saved.token)) {
                    it.optString("type") == "ready"
                }
                if (ready.getString("protocol") != "1" || ready.getString("deviceId") != saved.deviceId) {
                    throw CollaborationException("runtime_protocol_mismatch")
                }
                socket.supportsConnectionBoundTools =
                    ready.optJSONArray("capabilities")?.strings()?.contains("connectionBoundTools") == true
                toolLock.withLock {
                    kotlinx.coroutines.currentCoroutineContext().ensureActive()
                    if ("tools" in saved.scopes) register(socket, registry.values)
                    link.value = socket
                }
                status.value = ConnectionState.ONLINE
                error.value = null
                backoff = 250L
                for (frame in socket.frames) {
                    if (socket.closed.isCompleted) break
                    when (frame.optString("type")) {
                        "session.changed", "session.delta" -> handleSessionFrame(frame, socket)
                        "tool.invoke" -> scope.launch { handleInvocation(frame, socket) }
                    }
                }
                if (socket.closed.await() == 1008) throw CollaborationException("device_connection_rejected")
            } catch (failure: CollaborationException) {
                error.value = failure.code
                if (failure.code in setOf(
                        "invalid_device_token", "runtime_protocol_mismatch", "device_connection_rejected",
                        "connection_bound_tools_unsupported",
                    )) {
                    status.value = ConnectionState.REJECTED
                    return
                }
            } catch (failure: org.json.JSONException) {
                error.value = "invalid_runtime_response"
                status.value = ConnectionState.REJECTED
                return
            } finally {
                link.compareAndSet(socket, null)
                socket.close()
            }
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            status.value = ConnectionState.RECONNECTING
            delay(backoff)
            backoff = (backoff * 2).coerceAtMost(8_000)
        }
    }

    private suspend fun manageSubscription() {
        var subscribed: Pair<String, RuntimeSocket>? = null
        combine(selection, link, ::Pair).collect { (id, socket) ->
            val previous = subscribed
            if (previous != null && previous.first == id && previous.second === socket) return@collect
            subscribed = null
            try {
                if (previous != null && socket === previous.second) {
                    socket.send(obj("type" to "session.unsubscribe", "sessionId" to previous.first)) {
                        it.optString("type") == "session.unsubscribed" && it.optString("sessionId") == previous.first
                    }
                }
                if (id != null && socket != null) {
                    synchronized(sessionLock) {
                        if (selection.value == id && link.value === socket) live.clear()
                    }
                    socket.send(obj("type" to "session.subscribe", "sessionId" to id)) {
                        it.optString("type") == "session.changed" && it.optString("sessionId") == id
                    }
                    subscribed = id to socket
                    refresh.trySend(Unit)
                }
            } catch (failure: CollaborationException) {
                if (link.value === socket) error.value = failure.code
            }
        }
    }

    private fun handleSessionFrame(frame: JSONObject, socket: RuntimeSocket) = synchronized(sessionLock) {
        if (link.value !== socket || selection.value != frame.optString("sessionId")) return@synchronized
        if (frame.optString("type") == "session.changed") {
            if (frame.optBoolean("reset")) live.clear()
            refresh.trySend(Unit)
        } else {
            val event = frame.optJSONObject("event") ?: return@synchronized
            if (event.eventId() in historyIds) return@synchronized
            live.add(event)
            session.value = session.value?.copy(liveEvents = live.toList())
        }
    }

    private suspend fun history(id: String): List<JSONObject> {
        val result = LinkedHashMap<String, JSONObject>()
        val cursors = mutableSetOf<String>()
        var cursor: String? = null
        do {
            val page = listItems(id, cursor)
            page.items.forEach { result[it.eventId() ?: UUID.randomUUID().toString()] = it }
            cursor = page.nextPage
            if (cursor != null && !cursors.add(cursor)) throw CollaborationException("history_cursor_repeated")
        } while (cursor != null)
        return result.values.toList()
    }

    private suspend fun register(socket: RuntimeSocket, tools: Collection<ToolDefinition>) {
        if (!socket.supportsConnectionBoundTools && tools.any { it.connectionBound }) {
            throw CollaborationException("connection_bound_tools_unsupported")
        }
        val definitions = JSONArray(tools.map { it.json() })
        socket.send(obj("type" to "tools.replace", "tools" to definitions)) { it.optString("type") == "tools.registered" }
    }

    private suspend fun handleInvocation(frame: JSONObject, socket: RuntimeSocket) = invocationLock.withLock {
        try {
            if (link.value !== socket || socket.closed.isCompleted) return@withLock
            val id = frame.getString("invocationId")
            val tool = toolLock.withLock { registry[frame.getString("name")] }
            var result = journal.get(id)
            if (result == null && !frame.getBoolean("replay")) {
                if (!journal.tryStart(id)) return@withLock
                val invocation = ToolInvocation(
                    id, frame.getString("sessionId"), frame.getString("turnId"), frame.getString("callId"),
                    frame.getJSONObject("arguments"),
                )
                result = execute(tool, invocation)
                journal.complete(id, result)
            }
            if (result == null || result.optBoolean("started")) {
                result = failureFrame(id, "invocation_result_unknown")
            }
            if (socket.closed.isCompleted || link.value !== socket) return@withLock
            socket.send(result) { it.optString("type") == "tool.ack" && it.optString("invocationId") == id }
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            error.value = (failure as? CollaborationException)?.code ?: "invocation_result_unknown"
        }
    }

    private suspend fun execute(tool: ToolDefinition?, invocation: ToolInvocation): JSONObject = try {
        val text = (tool ?: throw CollaborationException("tool_unavailable")).execute(invocation).toString()
        val frame = obj("type" to "tool.result", "invocationId" to invocation.id, "success" to true, "output" to text)
        if (text.length > 30_000 || frame.toString().toByteArray(Charsets.UTF_8).size > FRAME_LIMIT) {
            failureFrame(invocation.id, "tool_result_too_large")
        } else frame
    } catch (failure: CancellationException) {
        throw failure
    } catch (failure: Exception) {
        failureFrame(invocation.id, (failure as? CollaborationException)?.code ?: "tool_execution_failed")
    }

    private fun failureFrame(id: String, code: String) =
        obj("type" to "tool.result", "invocationId" to id, "success" to false, "error" to code.take(2000))

    private fun sessionPath(id: String): String {
        require(runCatching { UUID.fromString(id).toString() }.getOrNull() == id)
        return "v1/sessions/$id"
    }

    private suspend fun request(path: String, body: JSONObject? = null, authorized: Boolean = true): Any =
        requestUrl(base.newBuilder().addPathSegments(path).build(), body, authorized)

    private suspend fun requestUrl(url: okhttp3.HttpUrl, body: JSONObject?, authorized: Boolean): Any =
        withContext(Dispatchers.IO) {
            val request = Request.Builder().url(url).apply {
                if (authorized) {
                    val credential = device.value ?: throw CollaborationException("device_not_paired")
                    header("Authorization", "Bearer ${credential.token}")
                }
                if (body != null) post(body.toString().toRequestBody("application/json".toMediaType()))
            }.build()
            try {
                val client = if (body == null) readTransport else transport
                client.newCall(request).execute().use { response ->
                    val payload = JSONObject(response.body?.string() ?: "{}")
                    if (!response.isSuccessful) {
                        throw CollaborationException(payload.optJSONObject("error")?.optString("code") ?: "http_${response.code}")
                    }
                    payload.get("data")
                }
            } catch (failure: java.io.IOException) {
                throw CollaborationException("http_unavailable", failure)
            } catch (failure: org.json.JSONException) {
                throw CollaborationException("invalid_http_response", failure)
            }
        }
}
