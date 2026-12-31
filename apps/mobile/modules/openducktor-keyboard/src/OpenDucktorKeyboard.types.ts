import type { ViewProps } from "react-native";

/** The native event of a hardware keyboard Enter press. */
export type HardwareEnterEvent = { nativeEvent: { shift: boolean } };

/**
 * The navigation keys that the view takes from the text input: none, Escape only, or Escape with
 * Up Arrow, Down Arrow, and Tab.
 */
export type HardwareNavigationKeys = "none" | "escape" | "all";

/** A hardware key that moves through or closes a suggestion list. */
export type HardwareNavigationKey = "up" | "down" | "tab" | "escape";

/** The native event of a hardware navigation key press. */
export type HardwareNavigationEvent = { nativeEvent: { key: HardwareNavigationKey } };

export type HardwareKeyboardViewProps = ViewProps & {
  /** Reports hardware Enter presses while `true`. */
  enabled: boolean;
  /** Receives each hardware Enter press with its Shift state. */
  onHardwareEnter: (event: HardwareEnterEvent) => void;
  /**
   * While `enabled`, the view takes these keys from the text input and reports them: `escape`
   * while a suggestion list shows, and `all` while the list has rows. Defaults to `none`.
   */
  navigationKeys?: HardwareNavigationKeys;
  /**
   * The text input takes the focus, the caret, and the last letters of the text input that left
   * with its screen, and the keyboard stays open. On iOS, set it after the transition of the
   * screen.
   */
  takesOverFocus?: boolean;
  /** Receives each navigation key press that `navigationKeys` takes. */
  onHardwareNavigation?: (event: HardwareNavigationEvent) => void;
};
