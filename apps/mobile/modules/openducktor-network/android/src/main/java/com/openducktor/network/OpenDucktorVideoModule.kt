package com.openducktor.network

import android.content.Context
import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

// Match the maximum number of outstanding frames on a browser video stream.
private const val MAX_VIDEO_FRAMES = 8

class OpenDucktorVideoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OpenDucktorVideo")
    View(BrowserVideoView::class) {
      Events("onSurface", "onPicture", "onFailure")
    }
    AsyncFunction("decode") { tag: Int, id: Int, bytes: ByteArray ->
      val view = appContext.findView<BrowserVideoView>(tag)
        ?: throw networkException(NetworkErrorCode.NETWORK, "Reopen the browser tab.")
      view.decode(id, bytes)
    }.runOnQueue(Queues.MAIN)
  }
}

class BrowserVideoView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), SurfaceHolder.Callback {
  override val shouldUseAndroidLayout = true
  private val onSurface by EventDispatcher<Map<String, Int>>()
  private val onPicture by EventDispatcher<Map<String, Int>>()
  private val onFailure by EventDispatcher<Map<String, String>>()
  private var decoder: Decoder? = null

  init {
    val video = SurfaceView(context)
    video.holder.addCallback(this)
    addView(video, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun surfaceCreated(holder: SurfaceHolder) {
    decoder = Decoder(holder.surface)
    onSurface(mapOf("tag" to id))
  }

  override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

  override fun surfaceDestroyed(holder: SurfaceHolder) {
    decoder?.close()
    decoder = null
    onSurface(mapOf("tag" to 0))
  }

  fun decode(id: Int, bytes: ByteArray) {
    val active = decoder ?: throw networkException(NetworkErrorCode.NETWORK, "Reopen the browser tab.")
    active.submit(id, bytes)
  }

  private inner class Decoder(private val surface: Surface) : MediaCodec.Callback() {
    private val thread = HandlerThread("BrowserVideo").apply { start() }
    private val worker = Handler(thread.looper)
    private val pending = ArrayDeque<Pair<Int, ByteArray>>()
    private val available = ArrayDeque<Int>()
    private var codec: MediaCodec? = null
    private var size = 0 to 0
    private var presentationNs = 0L

    fun submit(id: Int, bytes: ByteArray) {
      worker.post {
        guarded {
          // A VP8 key frame carries the coded dimensions in two little-endian words.
          if ((bytes[0].toInt() and 1) == 0) {
            fun dimension(i: Int) = (bytes[i].toInt() and 255) or ((bytes[i + 1].toInt() and 63) shl 8)
            val next = dimension(6) to dimension(8)
            if (size != next) {
              require(next.first in 1..1280 && next.second in 1..1280)
              release()
              size = next
              val mime = MediaFormat.MIMETYPE_VIDEO_VP8
              val format = MediaFormat.createVideoFormat(mime, size.first, size.second)
              format.setInteger(MediaFormat.KEY_PRIORITY, 0)
              if (Build.VERSION.SDK_INT >= 30) format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
              val decoder = MediaCodec.createDecoderByType(mime)
              codec = decoder
              decoder.setCallback(this, worker)
              decoder.configure(format, surface, null, 0)
              decoder.start()
            }
          }
          check(codec != null && pending.size < MAX_VIDEO_FRAMES)
          pending.addLast(id to bytes)
          drain()
        }
      }
    }

    private fun drain() {
      val active = codec ?: return
      while (available.isNotEmpty() && pending.isNotEmpty()) {
        val index = available.removeFirst()
        val (id, bytes) = pending.removeFirst()
        active.getInputBuffer(index)!!.apply {
          clear()
          put(bytes)
        }
        active.queueInputBuffer(index, 0, bytes.size, id.toLong(), 0)
      }
    }

    override fun onInputBufferAvailable(source: MediaCodec, index: Int) {
      if (source !== codec) return
      guarded {
        available.addLast(index)
        drain()
      }
    }

    override fun onOutputBufferAvailable(source: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
      if (source !== codec) return
      guarded {
        val now = System.nanoTime()
        val interval = 1_000_000_000L / 60
        // After idle or a stall, show the first response at the earliest vsync.
        // Only buffer jitter while frames arrive continuously.
        presentationNs = if (now > presentationNs + 2 * interval) now
          else (presentationNs + interval).coerceIn(now + interval, now + 2 * interval)
        source.releaseOutputBuffer(index, presentationNs)
        val id = info.presentationTimeUs.toInt()
        post { if (decoder === this) onPicture(mapOf("id" to id)) }
      }
    }

    override fun onOutputFormatChanged(source: MediaCodec, format: MediaFormat) = Unit
    override fun onError(source: MediaCodec, error: MediaCodec.CodecException) {
      if (source === codec) fail()
    }

    private inline fun guarded(run: () -> Unit) {
      try {
        run()
      } catch (_: RuntimeException) {
        fail()
      }
    }

    private fun fail() {
      release()
      post {
        if (decoder === this) onFailure(mapOf("message" to "Cannot decode VP8 video. Reopen the tab."))
      }
    }

    private fun release() {
      codec?.release()
      codec = null
      presentationNs = 0L
      size = 0 to 0
      pending.clear()
      available.clear()
    }

    fun close() {
      worker.post { release() }
      thread.quitSafely()
    }
  }
}
