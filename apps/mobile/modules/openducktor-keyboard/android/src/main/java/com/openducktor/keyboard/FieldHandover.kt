package com.openducktor.keyboard

import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.EditText
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

/**
 * Gives the focus of a text field to the field of the screen that takes its place. React renders the
 * new screen for some time, and the user types meanwhile. React drops the text events of a field
 * that left, so the new field also takes the letters that only the old field has.
 */
internal object FieldHandover {
  /** The new screen shows long before this limit, and then has the focus. */
  private const val HOLD_LIMIT_MS = 1000L

  /** The field that had the focus last. It keeps its text after React removes it from its screen. */
  private var last = WeakReference<EditText>(null)

  fun remember(field: EditText) {
    last = WeakReference(field)
  }

  /**
   * Keeps the input method on a hidden copy of a focused field that React just removed. Without a
   * text field, the keyboard changes its layout until the new screen shows. The copy is in the root
   * of the window, because React also removes the screen of the field.
   */
  fun holdRemoved(owner: ViewGroup) {
    val field = last.get() ?: return
    if ((field.parent as? ViewGroup)?.indexOfChild(field).let { it != null && it >= 0 }) return
    val root = owner.rootView as? ViewGroup ?: return
    val copy = EditText(owner.context)
    copy.inputType = field.inputType
    copy.imeOptions = field.imeOptions
    copy.setText(field.text.toString())
    copy.setSelection(field.selectionStart, field.selectionEnd)
    copy.alpha = 0f
    root.addView(copy, ViewGroup.LayoutParams(1, 1))
    copy.layout(0, 0, 1, 1)
    copy.requestFocus()
    remember(copy)
    root.postDelayed({ root.removeView(copy) }, HOLD_LIMIT_MS)
  }

  /** Runs before the first frame of the new field, because a field needs its size for the focus. */
  fun takeOver(owner: ViewGroup) {
    owner.viewTreeObserver.addOnPreDrawListener(
      object : ViewTreeObserver.OnPreDrawListener {
        override fun onPreDraw(): Boolean {
          owner.viewTreeObserver.removeOnPreDrawListener(this)
          val field = findField(owner) ?: return true
          val previous = last.get()
          if (previous != null && addsTo(field.text, previous.text)) {
            // React hears of this change like of typed text, and saves it in the draft.
            if (previous.text.length > field.text.length) field.setText(previous.text.toString())
            field.setSelection(previous.selectionStart, previous.selectionEnd)
          }
          // The user can close the keyboard while the field keeps the focus.
          if (isKeyboardOpen(owner)) SoftKeyboard.show(field) else field.requestFocus()
          return true
        }
      },
    )
  }

  private fun isKeyboardOpen(view: View): Boolean =
    ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true

  /** True when `next` is `current` with letters typed at one place. */
  private fun addsTo(current: CharSequence, next: CharSequence): Boolean {
    if (next.length < current.length) return false
    val prefix = current.commonPrefixWith(next).length
    return current.substring(prefix).let(next::endsWith)
  }

  private fun findField(view: View): EditText? {
    if (view is EditText) return view
    if (view !is ViewGroup) return null
    for (index in 0 until view.childCount) findField(view.getChildAt(index))?.let { return it }
    return null
  }
}
