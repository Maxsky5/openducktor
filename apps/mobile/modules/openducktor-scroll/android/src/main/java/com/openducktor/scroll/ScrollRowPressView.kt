package com.openducktor.scroll

import android.content.Context
import android.view.MotionEvent
import com.facebook.react.uimanager.PixelUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs

/** Draws press feedback for a scroll row. The child still handles taps and long presses. */
class ScrollRowPressView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val dragDistance = PixelUtil.toPixelFromDIP(8f)
  private var trackingPress = false
  private var startX = 0f
  private var startY = 0f

  var feedbackEnabled = true
    set(value) {
      field = value
      if (!value) finishFeedback()
    }

  var reduceMotion = false

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    val action = event.actionMasked
    when (action) {
      MotionEvent.ACTION_DOWN -> if (feedbackEnabled) {
        startX = event.rawX
        startY = event.rawY
        trackingPress = true
        animate().cancel()
        val scale = if (reduceMotion) 1f else 0.97f
        scaleX = scale
        scaleY = scale
        alpha = if (reduceMotion) 0.75f else 1f
      }
      MotionEvent.ACTION_MOVE -> if (trackingPress &&
        (abs(event.rawX - startX) > dragDistance || abs(event.rawY - startY) > dragDistance)
      ) finishFeedback()
      MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> finishFeedback()
      MotionEvent.ACTION_UP -> if (trackingPress) {
        trackingPress = false
        if (reduceMotion) finishFeedback()
        else animate().scaleX(1f).scaleY(1f).setDuration(120).start()
      }
    }
    val handled = super.dispatchTouchEvent(event)
    if (action == MotionEvent.ACTION_DOWN && !handled) finishFeedback()
    return handled
  }

  // Gesture Handler can recognize the press at the root without consuming it in the child view.
  override fun onTouchEvent(event: MotionEvent): Boolean = feedbackEnabled

  override fun onDetachedFromWindow() {
    finishFeedback()
    super.onDetachedFromWindow()
  }

  private fun finishFeedback() {
    trackingPress = false
    animate().cancel()
    alpha = 1f
    scaleX = 1f
    scaleY = 1f
  }
}
