package com.openducktor.network

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.net.InetAddress
import java.net.ServerSocket
import java.security.MessageDigest
import java.util.UUID
import kotlin.concurrent.thread

class PreviewView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onLocation by EventDispatcher<Map<String, Any>>()
  private val onConnection by EventDispatcher<Map<String, String>>()
  private val onFailure by EventDispatcher<Map<String, String>>()
  private var source: Map<String, String>? = null
  private var listener: ServerSocket? = null
  private var page: WebView? = null
  private val active = mutableSetOf<String>()
  private var lastCommand = 0

  // ProxyController affects every WebView in this process. Do not let another
  // preview change the runner while this page or its connections still exist.
  companion object {
    private var owner: PreviewView? = null
  }

  fun load(value: Map<String, String>) {
    if (source == value) return
    source = value
    if (isAttachedToWindow) start()
  }

  fun navigate(command: Map<String, Any>) {
    val id = (command["id"] as Number).toInt()
    if (id <= lastCommand) return
    lastCommand = id
    when (command["action"]) {
      "back" -> page?.goBack()
      "forward" -> page?.goForward()
      "reload" -> page?.reload()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    start()
  }

  private fun fail(message: String) {
    onFailure(mapOf("message" to message))
  }

  private fun start() {
    val request = source ?: return
    if (listener != null) return
    if (owner != null) return fail("Close the other local preview first.")
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      return fail("Update Android System WebView to use a local preview.")
    }
    try {
      val server = ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"))
      listener = server
      owner = this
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
      ProxyController.getInstance().setProxyOverride(config, { post(it) }) {
        if (listener === server) open(request)
      }
    } catch (e: Exception) {
      fail("Cannot start the browser proxy. Update Android System WebView and try again.")
    }
  }

  private fun listen(server: ServerSocket) = thread(name = "Preview", isDaemon = true) {
    try {
      while (!server.isClosed) {
        val socket = server.accept()
        socket.soTimeout = 10000
        post {
          active.retainAll(previewSockets.keys)
          if (listener !== server || active.size >= 64) {
            socket.close()
          } else {
            val id = UUID.randomUUID().toString()
            active.add(id)
            previewSockets[id] = socket
            onConnection(mapOf("id" to id))
          }
        }
      }
    } catch (e: java.io.IOException) {
      if (!server.isClosed) post { fail("The preview proxy stopped. Reload the page.") }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun open(request: Map<String, String>) {
    val key = MessageDigest.getInstance("SHA-256").digest(request.getValue("profile").toByteArray())
    val profile = "odt-" + key.joinToString("") { "%02x".format(it) }
    val browser = WebView(context)
    page = browser
    WebViewCompat.setProfile(browser, profile)
    browser.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      builtInZoomControls = true
      displayZoomControls = false
      useWideViewPort = true
      loadWithOverviewMode = true
    }
    browser.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
        request.url.scheme !in listOf("http", "https")

      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        fail("Android stopped the preview. Reload the page.")
        return true
      }

      override fun onPageFinished(view: WebView, url: String) {
        onLocation(mapOf("url" to url, "back" to view.canGoBack(), "forward" to view.canGoForward()))
      }

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) fail("Cannot load the page. Check the dev server and reload.")
      }
    }
    addView(browser, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    browser.loadUrl(request.getValue("url"))
  }

  override fun onDetachedFromWindow() {
    page?.let { removeView(it); it.destroy() }
    page = null
    listener?.close()
    listener = null
    active.forEach { previewSockets.remove(it)?.close() }
    active.clear()
    if (owner === this) {
      owner = null
      ProxyController.getInstance().clearProxyOverride({ it.run() }, {})
    }
    super.onDetachedFromWindow()
  }
}
