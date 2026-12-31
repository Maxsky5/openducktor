import ExpoModulesCore
import UIKit

public final class OpenDucktorKeyboardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenDucktorKeyboard")

    AsyncFunction("holdFocus") { (viewTag: Int) in
      guard let input = self.appContext?.findView(withTag: viewTag, ofType: UIView.self) else { return }
      MainActor.assumeIsolated { FieldHandover.hold(input) }
    }
    .runOnQueue(.main)

    View(HardwareKeyboardView.self) {
      Events("onHardwareEnter", "onHardwareNavigation")

      Prop("enabled") { (view: HardwareKeyboardView, enabled: Bool) in
        view.enabled = enabled
      }

      Prop("navigationKeys") { (view: HardwareKeyboardView, navigationKeys: String) in
        view.navigationKeys = navigationKeys
      }

      Prop("takesOverFocus") { (view: HardwareKeyboardView, takesOverFocus: Bool) in
        view.takesOverFocus = takesOverFocus
      }
    }
  }
}
