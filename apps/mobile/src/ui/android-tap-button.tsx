import type { ReactElement } from "react";
import type { Insets } from "react-native";
import {
  GestureDetector,
  useExclusiveGestures,
  useLongPressGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { TouchableProps } from "./touchable";

type AndroidTapButtonProps = Pick<
  TouchableProps,
  | "accessibilityRole"
  | "accessibilityLabel"
  | "accessibilityLiveRegion"
  | "accessibilityHint"
  | "accessibilityValue"
  | "accessibilityState"
  | "accessibilityActions"
  | "onAccessibilityAction"
  | "containerStyle"
  | "style"
  | "testID"
  | "nativeID"
  | "children"
> & {
  feedback: "opacity" | "scale";
  disabled?: boolean | undefined;
  dimmed?: boolean | undefined;
  hitSlop?: number | Insets | undefined;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
};

const ACTIVATE = [{ name: "activate" }] as const;
const ACTIVATE_AND_LONG_PRESS = [...ACTIVATE, { name: "longpress" }] as const;
const HOLD_LIMIT_MS = 0x7fff_ffff;
const LONG_PRESS_MS = 420;
const DISABLED_OPACITY = 0.5;

/** An Android control sends a completed tap to JavaScript without a Fabric event batch. */
export function AndroidTapButton({
  onPress,
  onLongPress,
  feedback,
  disabled = false,
  dimmed = false,
  hitSlop,
  containerStyle,
  style,
  accessibilityActions,
  onAccessibilityAction,
  testID,
  nativeID,
  children,
  ...accessibility
}: AndroidTapButtonProps): ReactElement {
  const reducedMotion = useReducedMotion();
  const releaseDuration = feedback === "scale" ? 80 : 240;
  const baseOpacity = dimmed ? DISABLED_OPACITY : 1;
  const pressProgress = useSharedValue(0);
  const pressedStyle = useAnimatedStyle(() => {
    const pressed = pressProgress.get();
    if (feedback === "opacity") return { opacity: baseOpacity * (1 - pressed * 0.6) };
    return reducedMotion
      ? { opacity: baseOpacity * (1 - pressed * 0.25) }
      : { transform: [{ scale: 1 - pressed * 0.03 }] };
  });
  const tap = useTapGesture({
    enabled: !disabled,
    hitSlop,
    maxDuration: HOLD_LIMIT_MS,
    onBegin: () => pressProgress.set(1),
    onActivate: () => scheduleOnRN(onPress),
    onFinalize: () =>
      pressProgress.set(reducedMotion ? 0 : withTiming(0, { duration: releaseDuration })),
  });
  const hold = useLongPressGesture({
    enabled: !disabled && onLongPress !== undefined,
    hitSlop,
    minDuration: LONG_PRESS_MS,
    onActivate: () => {
      if (onLongPress) scheduleOnRN(onLongPress);
    },
  });
  const tapOrHold = useExclusiveGestures(hold, tap);
  return (
    <GestureDetector gesture={onLongPress ? tapOrHold : tap}>
      <Animated.View
        {...accessibility}
        accessible
        focusable={!disabled}
        testID={testID}
        nativeID={nativeID}
        accessibilityActions={
          accessibilityActions ?? (onLongPress ? ACTIVATE_AND_LONG_PRESS : ACTIVATE)
        }
        onAccessibilityAction={
          onAccessibilityAction ??
          ((event) => {
            if (disabled) return;
            if (event.nativeEvent.actionName === "activate") onPress();
            if (event.nativeEvent.actionName === "longpress") onLongPress?.();
          })
        }
        onClick={disabled ? undefined : onPress}
        style={[containerStyle, style, pressedStyle]}
      >
        {children}
      </Animated.View>
    </GestureDetector>
  );
}
