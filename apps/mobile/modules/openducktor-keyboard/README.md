# OpenDucktor keyboard

This local Expo module reports hardware keyboard Enter presses with their Shift state.
While a suggestion list shows, it also reports Escape, and Up Arrow, Down Arrow, and Tab while the list has rows.
React Native key events do not include the Shift state.
Expo autolinking finds the module in `apps/mobile/modules`.

On Android, the `ModalStatusBar` native view applies its `darkIcons` prop to the status bar of its own window because the keyboard controller styles only the activity window.

`ui/app-system-bars.tsx` mounts this view in each Android modal.

## API

`index.ts` exports `HardwareKeyboardView`.
Put one multiline `TextInput` inside it.

- `enabled` turns the reports on or off.
- `onHardwareEnter` receives `{ nativeEvent: { shift } }` for each hardware Enter press.
- `navigationKeys` sets the keys that the view takes from the text input while `enabled` is `true`: `none` (the default), `escape`, or `all` for Escape, Up Arrow, Down Arrow, and Tab.
- Use `escape` while a suggestion list shows without rows, so that Tab and the arrow keys keep their usual action.
- `onHardwareNavigation` receives `{ nativeEvent: { key } }` for each of these keys, with `key` as `up`, `down`, `tab`, or `escape`.
- `takesOverFocus` gives the text input the focus of the text input that left the window before it. It has an effect only on Android.
- The view also accepts all `ViewProps`.

## Rules

- Plain hardware Enter sends `shift: false` and does not insert a newline.
- Shift+Enter sends `shift: true` and inserts a newline.
- While the text input has unfinished input method text, Enter and Shift+Enter commit that text and send no event.
- The software keyboard Return key always inserts a newline and sends no event.
- When `enabled` is `false`, the text input gets all keys as usual.
- A held Enter key sends one event.
- A held arrow key sends an event for each repeat. On Android, Tab and Escape send one event for each press.
- A navigation key with Shift, Alt, Control, or Command goes to the text input.
- While the text input has unfinished input method text, the navigation keys go to the input method and send no event.

## Platforms

On iOS, the view supplies `UIKeyCommand` objects for Return and Shift+Return.
UIKit collects key commands along the responder chain, so the view receives them while the text input has focus.
The commands have priority over the text input system.
For Shift+Return, the view inserts the newline into the focused text input.
On iOS, Return and Shift+Return commit marked text, such as an unfinished Japanese conversion, and send no event.

On Android, the view group reads each key event in `dispatchKeyEventPreIme`, before the input method.
An input method in hardware keyboard mode, such as Gboard, handles Enter and passes it on without the Shift state.
The view stops both Enter and Shift+Enter, so the input method never changes them.
For Shift+Enter, the view inserts the newline into the focused text input.
While the input method has composing text, such as an unfinished Japanese conversion, the view passes Enter and Shift+Enter to it and sends no event.
It handles `KEYCODE_ENTER` and `KEYCODE_NUMPAD_ENTER` from a physical keyboard only.
It skips events from a virtual device and events with `FLAG_SOFT_KEYBOARD`.

## Focus handover

A screen that takes the place of another screen can have the same text input, such as the session that a new chat starts.
React Native removes the old input before the new screen shows, and the system then closes the keyboard or changes its layout.
`FieldHandover` prevents this in two steps.

- When React removes the old input, a hidden copy in the window takes the focus, with the text and the caret. The Android view does this inside the removal, because a posted call can run after it. On iOS, the old field calls `holdFocus` before the removal, because UIKit resigns a field before its parent hears of the removal.
- With `takesOverFocus`, the input of the new screen takes the focus, the caret, and the letters that only the copy has. Android does this before the first frame of the view. On iOS, set it after the transition of the screen, because UIKit takes the focus from each view in a transition.
