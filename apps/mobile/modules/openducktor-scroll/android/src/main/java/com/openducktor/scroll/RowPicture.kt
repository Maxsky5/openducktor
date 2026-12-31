package com.openducktor.scroll

import android.content.Context
import android.graphics.Canvas
import android.graphics.Picture
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/** Record the row before FlashList reuses its cell. The fade replays only the drawing commands. */
class RowPicture(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val picture = Picture()

  init {
    setWillNotDraw(false)
  }

  fun capture(source: View?) {
    // A row that already left the native window has nothing to fade.
    if (source == null) return
    val canvas = picture.beginRecording(source.width, source.height)
    try {
      source.draw(canvas)
    } finally {
      picture.endRecording()
    }
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    canvas.drawPicture(picture)
  }
}
