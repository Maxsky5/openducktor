package com.openducktor.network

import android.os.Handler
import android.os.Looper
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import java.net.InetAddress
import java.net.ServerSocket
import java.util.UUID
import kotlin.concurrent.thread

// Android applies the override to the whole process. Only tabs in the same
// server, runner and workspace profile can share the listener and its streams.
internal object PreviewProxy {
  private val main = Handler(Looper.getMainLooper())
  private val tabs = linkedSetOf<PreviewView>()
  private val active = mutableSetOf<String>()
  private var listener: ServerSocket? = null
  private var profile: String? = null
  private var ready = false

  fun attach(tab: PreviewView, key: String) {
    if (profile != null && profile != key) {
      return tab.fail("Close the browser in the other workspace first.")
    }
    if (!tabs.add(tab)) return
    if (ready) return tab.open()
    if (listener != null) return
    profile = key
    try {
      val server = ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"))
      listener = server
      listen(server)
      val config = ProxyConfig.Builder()
        .addProxyRule("socks5://127.0.0.1:${server.localPort}")
        .removeImplicitRules()
        .setReverseBypassEnabled(true)
        .addBypassRule("localhost")
        .addBypassRule("localhost.")
        .addBypassRule("*.localhost")
        .addBypassRule("*.localhost.")
        .addBypassRule("127.0.0.0/8")
        .addBypassRule("[::1]")
        .addBypassRule("0.0.0.0")
        .addBypassRule("[::]")
        .build()
      ProxyController.getInstance().setProxyOverride(config, { main.post(it) }) {
        if (listener === server) {
          ready = true
          tabs.forEach { it.open() }
        }
      }
    } catch (e: Exception) {
      fail("Cannot start the browser proxy. Update Android System WebView and try again.")
    }
  }

  fun detach(tab: PreviewView) {
    if (!tabs.remove(tab) || tabs.isNotEmpty()) return
    close()
  }

  private fun fail(message: String) {
    tabs.forEach { it.fail(message) }
    tabs.clear()
    close()
  }

  private fun close() {
    ready = false
    profile = null
    listener?.close()
    listener = null
    active.forEach { previewSockets.remove(it)?.close() }
    active.clear()
    ProxyController.getInstance().clearProxyOverride({ it.run() }, {})
  }

  private fun listen(server: ServerSocket) = thread(name = "Preview", isDaemon = true) {
    try {
      while (!server.isClosed) {
        val socket = server.accept()
        socket.soTimeout = 10000
        main.post {
          active.retainAll(previewSockets.keys)
          if (listener !== server || active.size >= 64 || tabs.isEmpty()) {
            socket.close()
          } else {
            val id = UUID.randomUUID().toString()
            active.add(id)
            previewSockets[id] = socket
            tabs.first().connected(id)
          }
        }
      }
    } catch (e: java.io.IOException) {
      main.post { if (listener === server) fail("The preview proxy stopped. Reload the page.") }
    }
  }
}
