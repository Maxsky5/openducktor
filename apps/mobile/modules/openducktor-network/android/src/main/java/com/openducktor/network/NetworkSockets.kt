package com.openducktor.network

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

private const val NORMAL_CLOSE = 1000
private const val NO_CLOSE_STATUS = 1005

/** Owns the host channel sockets. All socket state lives on the network client's control scope. */
internal class NetworkSockets(private val client: OkHttpClient, private val control: CoroutineScope) {
  private class Socket(val task: WebSocket, val emit: (Map<String, Any>) -> Unit) {
    var open = false
  }

  private val sockets = mutableMapOf<String, Socket>()

  fun open(id: String, url: String, protocols: List<String>, headers: Map<String, String>, emit: (Map<String, Any>) -> Unit) {
    val request = try {
      buildRequest(url, protocols, headers)
    } catch (_: IllegalArgumentException) {
      emit(mapOf("id" to id, "kind" to "closed", "failed" to true))
      return
    }
    val task = client.newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        control.launch {
          val socket = sockets[id] ?: return@launch
          if (socket.task !== webSocket) return@launch
          socket.open = true
          emit(mapOf("id" to id, "kind" to "open", "protocol" to response.header("Sec-WebSocket-Protocol").orEmpty()))
        }
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        control.launch {
          if (sockets[id]?.task !== webSocket) return@launch
          emit(mapOf("id" to id, "kind" to "frame", "bytes" to bytes.toByteArray()))
        }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(if (code == NO_CLOSE_STATUS) NORMAL_CLOSE else code, reason)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        control.launch { complete(id, webSocket, failed = false) }
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        control.launch { complete(id, webSocket, failed = true) }
      }
    })
    sockets[id] = Socket(task, emit)
  }

  fun send(id: String, bytes: ByteArray) {
    val socket = sockets[id] ?: return
    if (!socket.task.send(bytes.toByteString())) {
      socket.task.cancel()
      complete(id, socket.task, failed = true)
    }
  }

  fun close(id: String) {
    val socket = sockets[id] ?: return
    if (!socket.open || !socket.task.close(NORMAL_CLOSE, null)) socket.task.cancel()
    complete(id, socket.task, failed = false)
  }

  fun invalidate() {
    for (socket in sockets.values) socket.task.cancel()
    sockets.clear()
  }

  private fun complete(id: String, task: WebSocket, failed: Boolean) {
    val socket = sockets[id] ?: return
    if (socket.task !== task) return
    sockets.remove(id)
    socket.emit(mapOf("id" to id, "kind" to "closed", "failed" to failed))
  }

  private fun buildRequest(url: String, protocols: List<String>, headers: Map<String, String>): Request {
    val request = Request.Builder().url(url)
    for ((name, value) in headers) request.header(name, value)
    if (headers.keys.none { it.equals("Origin", ignoreCase = true) }) {
      val origin = request.build().url.newBuilder()
        .username("").password("").encodedPath("/").query(null).fragment(null)
        .build().toString().removeSuffix("/")
      request.header("Origin", origin)
    }
    request.header("Sec-WebSocket-Protocol", protocols.joinToString(", "))
    return request.build()
  }
}
