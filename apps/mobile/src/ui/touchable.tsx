import { type ReactElement, type ReactNode, use, useMemo } from "react";
import {
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type AccessibilityProps,
  type Insets,
  Platform,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Touchable as GestureTouchable } from "react-native-gesture-handler";
import { useReducedMotion } from "react-native-reanimated";
import { createUnistylesElement, StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import {
  AndroidTapButton,
  DISABLED_OPACITY,
  LONG_PRESS_MS,
  PRESS_RELEASE_MS,
} from "./android-tap-button";
import { haptics } from "./haptics";
import { MenuTriggerContext } from "./menu-trigger-context";

/**
 * The press feedback of a control. Rows highlight their background, buttons and cards scale a
 * little, and plain text or icon controls dim. A transcript part that opens or closes shows no
 * press feedback: its own motion answers the press. Both platforms use the same feedback.
 */
type TouchFeedback = "highlight" | "scale" | "opacity" | "none";

export type TouchableProps = Pick<
  AccessibilityProps,
  | "accessibilityRole"
  | "accessibilityLabel"
  | "accessibilityHint"
  | "accessibilityState"
  | "accessibilityValue"
  | "accessibilityLiveRegion"
> & {
  feedback: TouchFeedback;
  onPress?: (() => void) | undefined;
  onLongPress?: (() => void) | undefined;
  /** The finger touches the control. The touch can still become a scroll or a long press. */
  onPressIn?: (() => void) | undefined;
  /** The touch ended without a press. Only an Android control without a highlight reports it. */
  onPressCancel?: (() => void) | undefined;
  delayLongPress?: number | undefined;
  disabled?: boolean | undefined;
  /** False for a control that waits for its own action: it stops taking presses but stays bright. */
  dimWhenDisabled?: boolean | undefined;
  /** The visual style: padding, background, radius, layout of the children. */
  style?: StyleProp<ViewStyle>;
  /** The layout of the touch area in its parent, such as `flex: 1`. */
  containerStyle?: StyleProp<ViewStyle>;
  /** The corner radius, so the highlight follows the shape. */
  radius?: number | undefined;
  hitSlop?: number | Insets | undefined;
  /** Extra screen reader actions, such as the actions of a row menu. Activate presses. */
  accessibilityActions?: readonly AccessibilityActionInfo[] | undefined;
  onAccessibilityAction?: ((event: AccessibilityActionEvent) => void) | undefined;
  testID?: string | undefined;
  nativeID?: string | undefined;
  children: ReactNode;
};

/** Show the pressed state at once. Ease back after release. */
const PRESS_DURATION = { tap: { in: 0, out: PRESS_RELEASE_MS }, hover: { in: 0, out: 0 } } as const;

const roundings = new Map<number, ViewStyle>();
/** One style object for each corner radius, so the style of a control keeps its identity. */
const roundingOf = (radius: number): ViewStyle => {
  let rounding = roundings.get(radius);
  if (!rounding) {
    rounding = { borderRadius: radius, borderCurve: "continuous" };
    roundings.set(radius, rounding);
  }
  return rounding;
};

const NO_FEEDBACK = {} as const;

/** The native button props of a press feedback. */
const feedbackPropsOf = (
  feedback: TouchFeedback,
  underlayColor: string,
  reducedMotion: boolean,
) => {
  switch (feedback) {
    case "highlight":
      return { underlayColor, activeUnderlayOpacity: 1 };
    case "opacity":
      return { activeOpacity: 0.4 };
    case "none":
      return NO_FEEDBACK;
    case "scale":
      return reducedMotion ? { activeOpacity: 0.75 } : { activeScale: 0.97 };
  }
};

const ACTIVATE = { name: "activate" } as const;
const LONG_PRESS_ACTION = { name: "longpress" } as const;
const NO_ACTIONS: readonly AccessibilityActionInfo[] = [];

/**
 * The Unistyles Babel plugin binds only the React Native and Reanimated views. The Gesture Handler
 * button is a native view of its own, and its ref is that view, so this wrapper binds the styles
 * in the same way: a theme change updates them in native code, with no render.
 */
const NativeTouchable = createUnistylesElement(GestureTouchable);

/**
 * A pressable control on the native button of Gesture Handler. The native button runs the press
 * feedback from the touch, so it shows in the next frame even while JavaScript works, and a
 * control costs one native view and no animation state. In a scroll view, the feedback waits
 * for the system tap delay, so a scroll that starts on a row does not flash it. The press commits
 * when the finger lifts.
 */
export function Touchable({
  feedback,
  onPress,
  onLongPress,
  onPressIn,
  onPressCancel,
  delayLongPress = LONG_PRESS_MS,
  disabled = false,
  dimWhenDisabled = true,
  style,
  containerStyle,
  radius = 0,
  hitSlop,
  accessibilityActions = NO_ACTIONS,
  onAccessibilityAction,
  testID,
  nativeID,
  children,
  ...accessibility
}: TouchableProps): ReactElement {
  const menu = use(MenuTriggerContext);
  const theme = useAppTheme();
  const reducedMotion = useReducedMotion();

  // Inside a native menu trigger on Android, this control opens the menu (see MenuTriggerContext).
  const press = (): void => {
    if (disabled) return;
    onPress?.();
    if (menu && !menu.onLongPress) {
      haptics.selection();
      menu.open();
    }
  };
  const longPress = (): void => {
    if (disabled) return;
    haptics.light();
    onLongPress?.();
    if (menu?.onLongPress) menu.open();
  };
  const hasLongPress = onLongPress !== undefined || menu?.onLongPress === true;
  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (disabled) return;
    const { actionName } = event.nativeEvent;
    if (actionName === "activate") press();
    else if (actionName === "longpress") longPress();
    else onAccessibilityAction?.(event);
  };

  const feedbackProps = feedbackPropsOf(feedback, theme.colors.fillStrong, reducedMotion);
  const dimmed = disabled && dimWhenDisabled;
  // The array keeps its identity while its parts do, so a render with the same styles sends no
  // new style props.
  const buttonStyle = useMemo(
    () => [
      containerStyle,
      style,
      radius > 0 ? roundingOf(radius) : null,
      feedback === "highlight" ? styles.clip : null,
      dimmed ? styles.dimmed : null,
    ],
    [containerStyle, dimmed, feedback, radius, style],
  );

  const resolvedAccessibilityState = {
    ...accessibility.accessibilityState,
    disabled: disabled || accessibility.accessibilityState?.disabled === true,
  };
  const resolvedAccessibilityActions = [
    ...(onPress || menu?.onLongPress === false ? [ACTIVATE] : NO_ACTIONS),
    ...(hasLongPress ? [LONG_PRESS_ACTION] : NO_ACTIONS),
    ...accessibilityActions,
  ];

  if (Platform.OS === "android" && feedback !== "highlight") {
    return (
      <AndroidTapButton
        {...accessibility}
        feedback={feedback}
        disabled={disabled}
        dimmed={dimmed}
        hitSlop={hitSlop}
        testID={testID}
        nativeID={nativeID}
        accessibilityState={resolvedAccessibilityState}
        accessibilityActions={resolvedAccessibilityActions}
        onAccessibilityAction={handleAccessibilityAction}
        onPress={press}
        onLongPress={hasLongPress ? longPress : undefined}
        onPressIn={onPressIn}
        onPressCancel={onPressCancel}
        delayLongPress={delayLongPress}
        style={buttonStyle}
      >
        {children}
      </AndroidTapButton>
    );
  }

  return (
    <NativeTouchable
      {...accessibility}
      {...feedbackProps}
      accessible
      // A control can stay pressable to explain why it is off, so either source marks it disabled.
      accessibilityState={resolvedAccessibilityState}
      accessibilityActions={resolvedAccessibilityActions}
      onAccessibilityAction={handleAccessibilityAction}
      testID={testID}
      nativeID={nativeID}
      disabled={disabled}
      hitSlop={hitSlop}
      touchSoundDisabled
      onPress={press}
      onLongPress={hasLongPress ? longPress : undefined}
      onPressIn={onPressIn}
      delayLongPress={delayLongPress}
      animationDuration={PRESS_DURATION}
      defaultOpacity={dimmed ? DISABLED_OPACITY : 1}
      // On Android the button applies `defaultOpacity` only when it mounts or after a press, so a
      // later change of `disabled` keeps the old look. The style opacity applies at once.
      style={buttonStyle}
    >
      {children}
    </NativeTouchable>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  dimmed: { opacity: DISABLED_OPACITY },
});
