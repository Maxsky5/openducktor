package com.openducktor.network

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.security.MessageDigest

class PreviewView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onLocation by EventDispatcher<Map<String, Any>>()
  private val onConnection by EventDispatcher<Map<String, String>>()
  private val onFailure by EventDispatcher<Map<String, String>>()
  private var source: Map<String, String>? = null
  private var page: WebView? = null
  private var lastCommand = 0

  var active = true
    set(value) {
      field = value
      if (value) page?.onResume() else page?.onPause()
    }

  internal fun connected(id: String) {
    onConnection(mapOf("id" to id))
  }

  fun load(value: Map<String, String>) {
    if (source == value) return
    if (source != null) return fail("Reopen the tab to change the browser profile.")
    source = value
    if (isAttachedToWindow) start()
  }

  private fun location(view: WebView, url: String, loading: Boolean) {
    onLocation(mapOf("url" to url, "title" to (if (loading) "" else view.title.orEmpty()), "back" to view.canGoBack(), "forward" to view.canGoForward(), "loading" to loading))
  }

  fun navigate(command: Map<String, Any>) {
    val id = (command["id"] as Number).toInt()
    if (id <= lastCommand) return
    lastCommand = id
    when (command["action"]) {
      "back" -> page?.goBack()
      "forward" -> page?.goForward()
      "reload" -> page?.reload()
      "stop" -> page?.let { view ->
        view.stopLoading()
        val current = view.copyBackForwardList().currentItem
        if (current == null) fail("Loading stopped. Reload the page.")
        else location(view, current.url, false)
      }
      "address" -> page?.loadUrl(command["url"] as String)
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    start()
  }

  internal fun fail(message: String) {
    onFailure(mapOf("message" to message))
  }

  private fun start() {
    val request = source ?: return
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      return fail("Update Android System WebView to use a local preview.")
    }
    PreviewProxy.attach(this, request.getValue("profile"))
  }

  @SuppressLint("SetJavaScriptEnabled")
  internal fun open() {
    val request = source ?: return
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

      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = location(view, url, true)

      override fun onPageFinished(view: WebView, url: String) {
        // The WebView can still draw a white frame after the load finishes.
        view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
          override fun onComplete(requestId: Long) {
            if (page === view && view.url == url) location(view, url, false)
          }
        })
      }

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) fail("Cannot load the page. Check the dev server and reload.")
      }
    }
    addView(browser, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    browser.loadUrl(request.getValue("url"))
    if (!active) browser.onPause()
  }

  override fun onDetachedFromWindow() {
    page?.let { removeView(it); it.destroy() }
    page = null
    PreviewProxy.detach(this)
    super.onDetachedFromWindow()
  }
}
