package com.openducktor.keyboard

import android.content.Context
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.widget.EditText
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Reports hardware keyboard Enter presses, with their Shift state, for a descendant text input.
 * With `navigationKeys` set to `escape`, it also reports Escape, which closes a suggestion list.
 * With `all`, it also reports Up, Down, and Tab, which move through the rows and insert one.
 * The view reads each key press before the input method. An input method in hardware keyboard
 * mode, such as Gboard, handles Enter itself and passes it on without Shift, so a later check would
 * read Shift+Enter as Enter. Both presses stop here: plain Enter only reports, and Shift+Enter also
 * inserts the line break.
 */
class HardwareKeyboardView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var reportsHardwareEnter = false
  var navigationKeys = "none"
  var takesOverFocus = false
  private val onHardwareEnter by EventDispatcher<Map<String, Any>>()
  private val onHardwareNavigation by EventDispatcher<Map<String, Any>>()

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (takesOverFocus) FieldHandover.takeOver(this)
  }

  override fun clearChildFocus(child: View?) {
    super.clearChildFocus(child)
    FieldHandover.holdRemoved(this)
  }

  override fun requestChildFocus(child: View?, focused: View?) {
    super.requestChildFocus(child, focused)
    if (focused is EditText) FieldHandover.remember(focused)
  }

  override fun dispatchKeyEventPreIme(event: KeyEvent): Boolean {
    if (!reportsHardwareEnter || !isHardwareKey(event)) {
      return super.dispatchKeyEventPreIme(event)
    }
    val input = findFocus() as? EditText
    // Each key goes to unfinished input method text, such as a Japanese conversion, first.
    if (input != null && BaseInputConnection.getComposingSpanStart(input.text) != -1) {
      return super.dispatchKeyEventPreIme(event)
    }
    val navigationKey = navigationKeyName(event)?.takeIf(::takesNavigationKey)
    if (navigationKey != null) {
      // A held arrow key moves again with each repeat. Tab and Escape act once.
      val repeats = navigationKey == "up" || navigationKey == "down"
      if (event.action == KeyEvent.ACTION_DOWN && (repeats || event.repeatCount == 0)) {
        onHardwareNavigation(mapOf("key" to navigationKey))
      }
      return true
    }
    if (!isEnter(event)) {
      return super.dispatchKeyEventPreIme(event)
    }
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
      onHardwareEnter(mapOf("shift" to event.isShiftPressed))
      if (event.isShiftPressed && input != null) insertLineBreak(input)
    }
    return true
  }

  /** `escape` takes Escape only, so Tab and the arrow keys keep their usual action. */
  private fun takesNavigationKey(key: String): Boolean =
    when (navigationKeys) {
      "all" -> true
      "escape" -> key == "escape"
      else -> false
    }
}

private fun insertLineBreak(input: EditText) {
  val text = input.text
  val start = minOf(input.selectionStart, input.selectionEnd).coerceAtLeast(0)
  val end = maxOf(input.selectionStart, input.selectionEnd).coerceAtLeast(0)
  text.replace(start, end, "\n")
}

private fun isEnter(event: KeyEvent): Boolean =
  event.keyCode == KeyEvent.KEYCODE_ENTER || event.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER

private fun navigationKeyName(event: KeyEvent): String? {
  if (event.isShiftPressed || event.isAltPressed || event.isCtrlPressed || event.isMetaPressed) {
    return null
  }
  return when (event.keyCode) {
    KeyEvent.KEYCODE_DPAD_UP -> "up"
    KeyEvent.KEYCODE_DPAD_DOWN -> "down"
    KeyEvent.KEYCODE_TAB -> "tab"
    KeyEvent.KEYCODE_ESCAPE -> "escape"
    else -> null
  }
}

private fun isHardwareKey(event: KeyEvent): Boolean {
  val device = event.device ?: return false
  // A software keyboard sends key events from a virtual device or with FLAG_SOFT_KEYBOARD.
  return !device.isVirtual && (event.flags and KeyEvent.FLAG_SOFT_KEYBOARD) == 0
}
