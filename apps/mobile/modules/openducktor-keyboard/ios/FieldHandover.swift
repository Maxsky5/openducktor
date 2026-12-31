import UIKit

/// Gives the focus of a text view to the text view of the screen that takes its place. React
/// removes the first one before the new screen shows, and UIKit then closes the keyboard. React
/// also drops the text events of a view that left, so the next view takes the letters that the user
/// typed meanwhile.
@MainActor
enum FieldHandover {
  /// The new screen shows long before this limit, and then has the focus.
  private static let holdLimit: TimeInterval = 1

  /// The hidden copy of the text view that left.
  private static weak var held: UITextView?

  /// Moves the focus of the text view in `input`, which leaves, to a hidden copy. The copy is in
  /// the window, because React also removes the screen of the text view.
  static func hold(_ input: UIView) {
    guard let field = textView(in: input), field.isFirstResponder, let window = field.window else {
      return
    }
    let copy = UITextView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    copy.alpha = 0
    copy.keyboardType = field.keyboardType
    copy.keyboardAppearance = field.keyboardAppearance
    copy.returnKeyType = field.returnKeyType
    copy.autocorrectionType = field.autocorrectionType
    copy.autocapitalizationType = field.autocapitalizationType
    copy.spellCheckingType = field.spellCheckingType
    copy.text = field.text
    window.addSubview(copy)
    copy.becomeFirstResponder()
    copy.selectedRange = field.selectedRange
    held = copy
    DispatchQueue.main.asyncAfter(deadline: .now() + holdLimit) { copy.removeFromSuperview() }
  }

  static func takeOver(_ field: UITextView) {
    field.becomeFirstResponder()
    guard let held, held.text.hasPrefix(field.text) else { return }
    let letters = String(held.text.dropFirst(field.text.count))
    // React hears of this change like of typed text, and saves it in the draft.
    if !letters.isEmpty { field.insertText(letters) }
    field.selectedRange = held.selectedRange
  }
}

@MainActor
func textView(in view: UIView) -> UITextView? {
  if let field = view as? UITextView { return field }
  for subview in view.subviews {
    if let field = textView(in: subview) { return field }
  }
  return nil
}
