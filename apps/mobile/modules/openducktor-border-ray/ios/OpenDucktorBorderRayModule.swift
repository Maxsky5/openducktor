import ExpoModulesCore
import QuartzCore
import UIKit

private let lengthRatio: CGFloat = 0.12
private let lengthMin: CGFloat = 50
private let lengthMax: CGFloat = 320
private let edgeInset: CGFloat = -0.5
private let dashAnimationKey = "odtBorderRayDash"

public final class OpenDucktorBorderRayModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenDucktorBorderRay")

    View(BorderRayView.self) {
      Prop("colorArgb") { (view: BorderRayView, colorArgb: Int32) in
        view.colorArgb = colorArgb
      }
      Prop("cornerRadius") { (view: BorderRayView, cornerRadius: Double) in
        view.cornerRadius = CGFloat(cornerRadius)
      }
      Prop("strokeWidth") { (view: BorderRayView, strokeWidth: Double) in
        view.strokeWidth = CGFloat(strokeWidth)
      }
      Prop("outset") { (view: BorderRayView, outset: Double) in
        view.outset = CGFloat(outset)
      }
      Prop("turnMs") { (view: BorderRayView, turnMs: Double) in
        view.turnMs = max(1, turnMs)
      }
      Prop("running") { (view: BorderRayView, running: Bool) in
        view.running = running
      }
    }
  }
}

/// Draws the running `BorderRay` on one `CAShapeLayer` animated by Core Animation.
final class BorderRayView: ExpoView {
  private let rayLayer = CAShapeLayer()
  private var perimeter: CGFloat = 0

  var colorArgb: Int32 = 0 {
    didSet {
      guard oldValue != colorArgb else { return }
      updateStrokeAppearance()
    }
  }

  var cornerRadius: CGFloat = 0 {
    didSet {
      guard oldValue != cornerRadius else { return }
      rebuildPath()
    }
  }

  var strokeWidth: CGFloat = 2.6 {
    didSet {
      guard oldValue != strokeWidth else { return }
      updateStrokeAppearance()
    }
  }

  var outset: CGFloat = 0 {
    didSet {
      guard oldValue != outset else { return }
      rebuildPath()
    }
  }

  var turnMs: Double = 3000 {
    didSet {
      guard oldValue != turnMs else { return }
      syncAnimation(restart: true)
    }
  }

  var running: Bool = false {
    didSet {
      guard oldValue != running else { return }
      syncAnimation(restart: false)
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    layer.masksToBounds = false
    rayLayer.fillColor = nil
    rayLayer.lineCap = .round
    rayLayer.lineJoin = .round
    rayLayer.masksToBounds = false
    layer.addSublayer(rayLayer)
    updateStrokeAppearance()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    rebuildPath()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncAnimation(restart: false)
  }

  private func updateStrokeAppearance() {
    let bits = UInt32(bitPattern: colorArgb)
    let alpha = CGFloat((bits >> 24) & 0xff) / 255.0
    let red = CGFloat((bits >> 16) & 0xff) / 255.0
    let green = CGFloat((bits >> 8) & 0xff) / 255.0
    let blue = CGFloat(bits & 0xff) / 255.0
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    rayLayer.strokeColor = UIColor(red: red, green: green, blue: blue, alpha: alpha).cgColor
    rayLayer.lineWidth = max(0, strokeWidth)
    CATransaction.commit()
  }

  private func rebuildPath() {
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else {
      perimeter = 0
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      rayLayer.path = nil
      CATransaction.commit()
      syncAnimation(restart: false)
      return
    }
    let pad = outset + edgeInset
    let rectWidth = max(width - pad * 2, 1)
    let rectHeight = max(height - pad * 2, 1)
    let left = (width - rectWidth) * 0.5
    let top = (height - rectHeight) * 0.5
    let right = left + rectWidth
    let bottom = top + rectHeight
    let r = max(0, min(cornerRadius - edgeInset, min(rectWidth, rectHeight) * 0.5))

    let path = CGMutablePath()
    path.move(to: CGPoint(x: left + r, y: top))
    path.addLine(to: CGPoint(x: right - r, y: top))
    if r > 0 {
      path.addArc(
        tangent1End: CGPoint(x: right, y: top),
        tangent2End: CGPoint(x: right, y: top + r),
        radius: r
      )
    }
    path.addLine(to: CGPoint(x: right, y: bottom - r))
    if r > 0 {
      path.addArc(
        tangent1End: CGPoint(x: right, y: bottom),
        tangent2End: CGPoint(x: right - r, y: bottom),
        radius: r
      )
    }
    path.addLine(to: CGPoint(x: left + r, y: bottom))
    if r > 0 {
      path.addArc(
        tangent1End: CGPoint(x: left, y: bottom),
        tangent2End: CGPoint(x: left, y: bottom - r),
        radius: r
      )
    }
    path.addLine(to: CGPoint(x: left, y: top + r))
    if r > 0 {
      path.addArc(
        tangent1End: CGPoint(x: left, y: top),
        tangent2End: CGPoint(x: left + r, y: top),
        radius: r
      )
    }
    path.closeSubpath()

    let across = rectWidth - 2 * r
    let down = rectHeight - 2 * r
    let arc = (.pi * r) / 2
    let nextPerimeter = max(1, 2 * (across + down) + 4 * arc)
    let rayLength = min(nextPerimeter, min(max(nextPerimeter * lengthRatio, lengthMin), lengthMax))
    let perimeterChanged = abs(nextPerimeter - perimeter) > 0.25
    perimeter = nextPerimeter

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    rayLayer.frame = bounds
    rayLayer.path = path
    rayLayer.lineDashPattern = [
      NSNumber(value: Double(rayLength)),
      NSNumber(value: Double(max(1, nextPerimeter - rayLength))),
    ]
    rayLayer.lineDashPhase = rayLength
    CATransaction.commit()
    syncAnimation(restart: perimeterChanged)
  }

  private func syncAnimation(restart: Bool) {
    let shouldRun = running && window != nil && perimeter > 0
    if !shouldRun {
      rayLayer.removeAnimation(forKey: dashAnimationKey)
      return
    }
    if rayLayer.animation(forKey: dashAnimationKey) != nil && !restart { return }
    let rayLength = CGFloat(rayLayer.lineDashPattern?.first?.doubleValue ?? 0)
    let animation = CABasicAnimation(keyPath: "lineDashPhase")
    animation.fromValue = rayLength
    animation.toValue = rayLength - perimeter
    animation.duration = turnMs / 1000.0
    animation.repeatCount = .infinity
    animation.timingFunction = CAMediaTimingFunction(name: .linear)
    animation.isRemovedOnCompletion = false
    rayLayer.add(animation, forKey: dashAnimationKey)
  }
}
