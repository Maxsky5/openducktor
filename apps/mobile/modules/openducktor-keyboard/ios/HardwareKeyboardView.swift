import ExpoModulesCore
import UIKit

/// Reports hardware keyboard Return presses, with their Shift state, for a descendant text input.
/// With `navigationKeys` set to `escape`, it also reports Escape, which closes a suggestion list.
/// With `all`, it also reports Up Arrow, Down Arrow, and Tab, which move through the rows and
/// insert one.
/// UIKit collects key commands along the responder chain from the first responder,
/// so this view receives them while a descendant text view has focus.
/// Key commands fire only for hardware keyboards. The software keyboard Return keeps inserting a newline.
final class HardwareKeyboardView: ExpoView {
  let onHardwareEnter = EventDispatcher()
  let onHardwareNavigation = EventDispatcher()
  var enabled = false
  var navigationKeys = "none"
  /// The text view takes the focus that `FieldHandover` holds. Set it after the transition of the
  /// screen, because UIKit takes the focus from each view in a transition.
  var takesOverFocus = false {
    didSet {
      if takesOverFocus, !oldValue, let field = textView(in: self) { FieldHandover.takeOver(field) }
    }
  }

  private lazy var returnCommands = [
    keyCommand(input: "\r", modifiers: [], action: #selector(handleReturn(_:))),
    keyCommand(input: "\r", modifiers: .shift, action: #selector(handleShiftReturn(_:))),
  ]

  private lazy var escapeCommands = [
    keyCommand(input: UIKeyCommand.inputEscape, modifiers: [], action: #selector(handleEscape(_:))),
  ]

  private lazy var rowCommands = [
    keyCommand(input: UIKeyCommand.inputUpArrow, modifiers: [], action: #selector(handleUp(_:))),
    keyCommand(input: UIKeyCommand.inputDownArrow, modifiers: [], action: #selector(handleDown(_:))),
    keyCommand(input: "\t", modifiers: [], action: #selector(handleTab(_:))),
  ]

  override var keyCommands: [UIKeyCommand]? {
    guard enabled else { return nil }
    // An input method that composes text, such as a Japanese conversion, keeps these keys.
    if navigationKeys == "none" || focusedTextInput()?.markedTextRange != nil {
      return returnCommands
    }
    return navigationKeys == "all"
      ? returnCommands + escapeCommands + rowCommands
      : returnCommands + escapeCommands
  }

  @objc private func handleReturn(_ command: UIKeyCommand) {
    reportReturn(shift: false)
  }

  @objc private func handleShiftReturn(_ command: UIKeyCommand) {
    reportReturn(shift: true)
  }

  @objc private func handleUp(_ command: UIKeyCommand) {
    onHardwareNavigation(["key": "up"])
  }

  @objc private func handleDown(_ command: UIKeyCommand) {
    onHardwareNavigation(["key": "down"])
  }

  @objc private func handleTab(_ command: UIKeyCommand) {
    onHardwareNavigation(["key": "tab"])
  }

  @objc private func handleEscape(_ command: UIKeyCommand) {
    onHardwareNavigation(["key": "escape"])
  }

  private func reportReturn(shift: Bool) {
    let input = focusedTextInput()
    // Return and Shift+Return commit marked text, such as an unfinished Japanese conversion. They do not send.
    if let input = input, input.markedTextRange != nil {
      input.unmarkText()
      return
    }
    onHardwareEnter(["shift": shift])
    if shift {
      // The key command consumes the key press, so insert the newline that the text input would insert.
      input?.insertText("\n")
    }
  }

  private func keyCommand(input: String, modifiers: UIKeyModifierFlags, action: Selector) -> UIKeyCommand {
    let command = UIKeyCommand(input: input, modifierFlags: modifiers, action: action)
    // Without priority, the text input handles the key before the responder chain sees the key command.
    command.wantsPriorityOverSystemBehavior = true
    return command
  }

  private func focusedTextInput() -> UITextInput? {
    return firstResponderTextInput(in: self)
  }
}

@MainActor
private func firstResponderTextInput(in view: UIView) -> UITextInput? {
  if view.isFirstResponder, let input = view as? UITextInput {
    return input
  }
  for subview in view.subviews {
    if let input = firstResponderTextInput(in: subview) {
      return input
    }
  }
  return nil
}
