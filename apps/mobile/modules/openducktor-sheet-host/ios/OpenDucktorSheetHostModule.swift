import ExpoModulesCore
import UIKit

public final class OpenDucktorSheetHostModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenDucktorSheetHost")
    View(SheetHostView.self) {}
  }
}

final class SheetHostView: ExpoView {
  private var modalHost: UIView?
  private var sheetWindow: SheetWindow?
  private weak var previousKeyWindow: UIWindow?

  // React Native retains the modal host until the native dismissal completes. Keep its window
  // for the same lifetime so the board can navigate during the UIKit slide.
  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    modalHost = childComponentView
    attachModalIfNeeded()
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    childComponentView.removeFromSuperview()
    guard modalHost === childComponentView else { return }
    modalHost = nil
    closeWindow()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    attachModalIfNeeded()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if let frame = window?.frame, let sheetWindow, sheetWindow.frame != frame {
      sheetWindow.frame = frame
    }
  }

  private func attachModalIfNeeded() {
    guard let modalHost else { return }
    if let presenter = sheetWindow?.rootViewController {
      if modalHost.superview !== presenter.view {
        presenter.view.addSubview(modalHost)
      }
      return
    }
    guard let window, let scene = window.windowScene else { return }

    let presenter = UIViewController()
    let overlay = SheetWindow(windowScene: scene)
    overlay.frame = window.frame
    overlay.windowLevel = UIWindow.Level(rawValue: window.windowLevel.rawValue + 1)
    overlay.overrideUserInterfaceStyle = window.overrideUserInterfaceStyle
    overlay.backgroundColor = .clear
    presenter.view.backgroundColor = .clear
    overlay.rootViewController = presenter
    previousKeyWindow = scene.keyWindow
    sheetWindow = overlay
    overlay.makeKeyAndVisible()
    presenter.view.addSubview(modalHost)
  }

  private func closeWindow() {
    guard let overlay = sheetWindow else { return }

    let restoreKeyWindow = overlay.isKeyWindow
    overlay.isHidden = true
    if restoreKeyWindow, let previousKeyWindow, !previousKeyWindow.isHidden,
       previousKeyWindow.windowScene === overlay.windowScene {
      previousKeyWindow.makeKey()
    }
    overlay.rootViewController = nil
    sheetWindow = nil
    previousKeyWindow = nil
  }
}

private final class SheetWindow: UIWindow {
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard let sheet = rootViewController?.presentedViewController else { return nil }
    if sheet.isBeingDismissed,
       let sheetLayer = sheet.viewIfLoaded?.layer.presentation(),
       let windowLayer = layer.presentation(),
       !sheetLayer.bounds.contains(sheetLayer.convert(point, from: windowLayer)) {
      return nil
    }
    return super.hitTest(point, with: event)
  }
}
