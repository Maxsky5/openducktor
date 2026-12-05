package com.openducktor.borderray

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OpenDucktorBorderRayModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OpenDucktorBorderRay")

    View(BorderRayView::class) {
      Prop("colorArgb") { view: BorderRayView, colorArgb: Int ->
        view.colorArgb = colorArgb
      }
      Prop("cornerRadius") { view: BorderRayView, cornerRadius: Float ->
        view.cornerRadius = cornerRadius
      }
      Prop("strokeWidth") { view: BorderRayView, strokeWidth: Float ->
        view.strokeWidth = strokeWidth
      }
      Prop("outset") { view: BorderRayView, outset: Float ->
        view.outset = outset
      }
      Prop("turnMs") { view: BorderRayView, turnMs: Int ->
        view.turnMs = turnMs
      }
      Prop("running") { view: BorderRayView, running: Boolean ->
        view.running = running
      }
    }
  }
}
