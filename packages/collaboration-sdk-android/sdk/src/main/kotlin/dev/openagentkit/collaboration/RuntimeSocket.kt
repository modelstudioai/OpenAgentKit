package dev.openagentkit.collaboration

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

internal const val FRAME_LIMIT = 65_536

internal class RuntimeSocket(client: OkHttpClient, request: Request) : WebSocketListener() {
    private val mutex = Mutex()
    private val open = CompletableDeferred<Unit>()
    val closed = CompletableDeferred<Int>()
    val frames = Channel<JSONObject>(128)
    var supportsConnectionBoundTools = false
    private val gate = Any()
    private var pending: Pending? = null
    private val socket = client.newWebSocket(request, this)

    private class Pending(val accepts: (JSONObject) -> Boolean, val result: CompletableDeferred<JSONObject>)

    override fun onOpen(webSocket: WebSocket, response: Response) {
        open.complete(Unit)
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
        if (closed.isCompleted) return
        val frame = runCatching { JSONObject(text) }.getOrNull()
        if (frame == null || text.toByteArray(Charsets.UTF_8).size > FRAME_LIMIT) {
            close()
            return
        }
        synchronized(gate) {
            val waiter = pending
            if (waiter != null && frame.optString("type") == "error") {
                pending = null
                waiter.result.completeExceptionally(CollaborationException(frame.optString("code", "runtime_error")))
            } else if (waiter != null && waiter.accepts(frame)) {
                pending = null
                waiter.result.complete(frame)
            } else if (frames.trySend(frame).isFailure) {
                close()
            }
        }
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        finish(code)
        webSocket.close(code, null)
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = finish(code)

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = finish(1006)

    suspend fun send(frame: JSONObject, accepts: (JSONObject) -> Boolean): JSONObject = mutex.withLock {
        val data = frame.toString()
        if (data.toByteArray(Charsets.UTF_8).size > FRAME_LIMIT) throw CollaborationException("frame_too_large")
        try {
            withTimeout(10_000) {
                open.await()
                val waiter = Pending(accepts, CompletableDeferred())
                synchronized(gate) {
                    if (closed.isCompleted) throw CollaborationException("connection_closed")
                    pending = waiter
                    if (!socket.send(data)) {
                        pending = null
                        throw CollaborationException("connection_closed")
                    }
                }
                // A cancelled request closes the connection so its reply cannot be mistaken for the next one.
                try {
                    waiter.result.await()
                } finally {
                    synchronized(gate) {
                        if (pending === waiter) {
                            pending = null
                            close()
                        }
                    }
                }
            }
        } catch (error: TimeoutCancellationException) {
            close()
            throw CollaborationException("runtime_timeout", error)
        }
    }

    fun close() {
        finish(1000)
        if (!socket.close(1000, null)) socket.cancel()
    }

    private fun finish(code: Int) {
        synchronized(gate) {
            if (!closed.complete(code)) return
            val failure = CollaborationException(if (code == 1008) "device_connection_rejected" else "connection_closed")
            open.completeExceptionally(failure)
            pending?.result?.completeExceptionally(failure)
            pending = null
            frames.close()
        }
    }
}
