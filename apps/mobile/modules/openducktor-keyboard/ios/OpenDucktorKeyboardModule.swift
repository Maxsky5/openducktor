import ExpoModulesCore

public final class OpenDucktorKeyboardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenDucktorKeyboard")

    View(HardwareKeyboardView.self) {
      Events("onHardwareEnter", "onHardwareNavigation")

      Prop("enabled") { (view: HardwareKeyboardView, enabled: Bool) in
        view.enabled = enabled
      }

      Prop("navigationKeys") { (view: HardwareKeyboardView, navigationKeys: String) in
        view.navigationKeys = navigationKeys
      }
    }
  }
}
