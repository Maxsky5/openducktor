package com.openducktor.network

import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.DataInputStream
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

internal val previewSockets = ConcurrentHashMap<String, Socket>()

class OpenDucktorPreviewModule : Module() {
  private val io = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  override fun definition() = ModuleDefinition {
    Name("OpenDucktorPreview")

    View(PreviewView::class) {
      Events("onConnection", "onLocation", "onFailure")
      Prop("active") { view: PreviewView, active: Boolean -> view.active = active }
      Prop("source") { view: PreviewView, source: Map<String, String> -> view.load(source) }
      Prop("command") { view: PreviewView, command: Map<String, Any> -> view.navigate(command) }
    }
    AsyncFunction("picture") { tag: Int, bytes: ByteArray ->
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) {
        throw networkException(NetworkErrorCode.NETWORK, "Update Android System WebView.")
      }
      val page = appContext.findView<View>(tag)?.browser() ?: throw networkException(NetworkErrorCode.NETWORK, "Reopen the browser tab.")
      val origin = Uri.parse("https://browser.openducktor.invalid")
      WebViewCompat.postWebMessage(page, WebMessageCompat(bytes), origin)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("read") { id: String, count: Int, exact: Boolean ->
      val socket = previewSockets[id] ?: return@AsyncFunction null
      val data = ByteArray(count)
      val input = socket.getInputStream()
      if (exact) {
        DataInputStream(input).readFully(data)
        data
      } else {
        socket.soTimeout = 0
        val length = input.read(data)
        if (length < 0) null else if (length == count) data else data.copyOf(length)
      }
    }.runOnQueue(io)
    AsyncFunction("write") { id: String, bytes: ByteArray ->
      val socket = previewSockets[id] ?: throw canceledException()
      socket.getOutputStream().write(bytes)
    }.runOnQueue(io)
    Function("close") { id: String -> previewSockets.remove(id)?.close() }
    OnDestroy {
      previewSockets.keys.forEach { previewSockets.remove(it)?.close() }
      io.cancel()
    }
  }
}

private fun View.browser(): WebView? {
  if (this is WebView) return this
  if (this is ViewGroup) {
    for (index in 0 until childCount) getChildAt(index).browser()?.let { return it }
  }
  return null
}
