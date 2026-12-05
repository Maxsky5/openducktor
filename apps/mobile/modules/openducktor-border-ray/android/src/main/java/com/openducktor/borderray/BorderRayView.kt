package com.openducktor.borderray

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.RectF
import android.view.View
import android.view.animation.LinearInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.max
import kotlin.math.min

private const val LENGTH_RATIO = 0.12f
private const val LENGTH_MIN_DP = 50f
private const val LENGTH_MAX_DP = 320f
private const val EDGE_INSET_DP = -0.5f

/**
 * Draws the running `BorderRay` stroke on one native view with zero per-frame allocations.
 */
class BorderRayView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val density = context.resources.displayMetrics.density
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val trackPath = Path()
  private val segmentPath = Path()
  private val arcRect = RectF()
  private val pathMeasure = PathMeasure()
  private var perimeter = 0f
  private var rayLength = 0f
  private var progress = 0f
  private var animator: ValueAnimator? = null

  var colorArgb: Int = 0
    set(value) {
      if (field == value) return
      field = value
      paint.color = value
      invalidate()
    }

  var cornerRadius: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      rebuildPath()
    }

  var strokeWidth: Float = 2.6f
    set(value) {
      if (field == value) return
      field = value
      paint.strokeWidth = max(0f, value) * density
      invalidate()
    }

  var outset: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      rebuildPath()
    }

  var turnMs: Int = 3000
    set(value) {
      val clamped = max(1, value)
      if (field == clamped) return
      field = clamped
      syncAnimator(restart = true)
    }

  var running: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      syncAnimator(restart = false)
    }

  init {
    setWillNotDraw(false)
    paint.strokeWidth = strokeWidth * density
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    rebuildPath()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    syncAnimator(restart = false)
  }

  override fun onDetachedFromWindow() {
    stopAnimator()
    super.onDetachedFromWindow()
  }

  override fun onVisibilityChanged(changedView: View, visibility: Int) {
    super.onVisibilityChanged(changedView, visibility)
    syncAnimator(restart = false)
  }

  override fun onDraw(canvas: Canvas) {
    if (perimeter <= 0f || rayLength <= 0f || paint.strokeWidth <= 0f) return
    val head = progress * perimeter
    val tail = head - rayLength
    segmentPath.rewind()
    if (tail >= 0f) {
      pathMeasure.getSegment(tail, head, segmentPath, true)
    } else {
      pathMeasure.getSegment(perimeter + tail, perimeter, segmentPath, true)
      if (head > 0f) pathMeasure.getSegment(0f, head, segmentPath, false)
    }
    canvas.drawPath(segmentPath, paint)
  }

  private fun rebuildPath() {
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) {
      perimeter = 0f
      rayLength = 0f
      stopAnimator()
      return
    }
    val pad = (outset + EDGE_INSET_DP) * density
    val rectW = max(w - pad * 2f, density)
    val rectH = max(h - pad * 2f, density)
    val left = (w - rectW) * 0.5f
    val top = (h - rectH) * 0.5f
    val right = left + rectW
    val bottom = top + rectH
    val r = max(0f, min((cornerRadius - EDGE_INSET_DP) * density, min(rectW, rectH) * 0.5f))

    trackPath.rewind()
    trackPath.moveTo(left + r, top)
    trackPath.lineTo(right - r, top)
    if (r > 0f) {
      arcRect.set(right - 2f * r, top, right, top + 2f * r)
      trackPath.arcTo(arcRect, -90f, 90f, false)
    }
    trackPath.lineTo(right, bottom - r)
    if (r > 0f) {
      arcRect.set(right - 2f * r, bottom - 2f * r, right, bottom)
      trackPath.arcTo(arcRect, 0f, 90f, false)
    }
    trackPath.lineTo(left + r, bottom)
    if (r > 0f) {
      arcRect.set(left, bottom - 2f * r, left + 2f * r, bottom)
      trackPath.arcTo(arcRect, 90f, 90f, false)
    }
    trackPath.lineTo(left, top + r)
    if (r > 0f) {
      arcRect.set(left, top, left + 2f * r, top + 2f * r)
      trackPath.arcTo(arcRect, 180f, 90f, false)
    }
    trackPath.close()

    pathMeasure.setPath(trackPath, true)
    perimeter = pathMeasure.length
    val minLen = LENGTH_MIN_DP * density
    val maxLen = LENGTH_MAX_DP * density
    rayLength = min(perimeter, min(max(perimeter * LENGTH_RATIO, minLen), maxLen))
    syncAnimator(restart = false)
    invalidate()
  }

  private fun syncAnimator(restart: Boolean) {
    val shouldRun = running && isAttachedToWindow && isShown && perimeter > 0f
    if (!shouldRun) {
      stopAnimator()
      progress = 0f
      invalidate()
      return
    }
    if (animator != null && !restart) return
    stopAnimator()
    progress = 0f
    animator = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = turnMs.toLong()
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener { animation ->
        progress = animation.animatedValue as Float
        invalidate()
      }
      start()
    }
  }

  private fun stopAnimator() {
    animator?.cancel()
    animator = null
  }
}
