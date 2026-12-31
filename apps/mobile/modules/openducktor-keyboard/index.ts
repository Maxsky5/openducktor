import { requireNativeModule, requireNativeView } from "expo";
import type { ComponentType } from "react";
import type { HardwareKeyboardViewProps } from "./src/OpenDucktorKeyboard.types";

export type {
  HardwareEnterEvent,
  HardwareKeyboardViewProps,
  HardwareNavigationEvent,
  HardwareNavigationKey,
  HardwareNavigationKeys,
} from "./src/OpenDucktorKeyboard.types";

/**
 * Wraps a multiline `TextInput` and reports hardware keyboard Enter with its Shift state.
 * Plain Enter does not insert a newline. Shift+Enter inserts a newline. With `navigationKeys`,
 * it also reports Escape, and Up Arrow, Down Arrow, and Tab.
 */
export const HardwareKeyboardView: ComponentType<HardwareKeyboardViewProps> =
  requireNativeView<HardwareKeyboardViewProps>("OpenDucktorKeyboard");

const KeyboardModule = requireNativeModule<{
  showKeyboard(viewTag: number): Promise<boolean>;
  holdFocus(viewTag: number): Promise<void>;
}>("OpenDucktorKeyboard");

/**
 * Android only: focuses the text field with this view tag, or the first focusable view inside it,
 * and opens the keyboard once its window has the focus. Resolves to false when the view is gone.
 */
export const showKeyboard = (viewTag: number): Promise<boolean> =>
  KeyboardModule.showKeyboard(viewTag);

/**
 * iOS only: keeps the keyboard and the letters of a focused text field that leaves with its screen,
 * until the field of the next screen takes the focus with `takesOverFocus`. The Android view does
 * this itself when React removes its focused field.
 */
export const holdFocus = (viewTag: number): Promise<void> => KeyboardModule.holdFocus(viewTag);
