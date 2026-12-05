import type { ReactElement } from "react";
import { type Insets, View } from "react-native";
import {
  GestureDetector,
  useExclusiveGestures,
  useLongPressGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  type SharedValue,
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
  feedback: "none" | "opacity" | "scale";
  disabled?: boolean | undefined;
  dimmed?: boolean | undefined;
  hitSlop?: number | Insets | undefined;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
};

type GestureProps = {
  disabled: boolean;
  hitSlop: number | Insets | undefined;
  reducedMotion: boolean;
  releaseDuration: number;
  pressProgress: SharedValue<number> | null;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  children: ReactElement;
};

const ACTIVATE = [{ name: "activate" }] as const;
const ACTIVATE_AND_LONG_PRESS = [...ACTIVATE, { name: "longpress" }] as const;
const HOLD_LIMIT_MS = 0x7fff_ffff;
const LONG_PRESS_MS = 420;
const DISABLED_OPACITY = 0.5;

function useDirectTapGesture({
  disabled,
  hitSlop,
  reducedMotion,
  releaseDuration,
  pressProgress,
  onPress,
}: Omit<GestureProps, "children" | "onLongPress">) {
  return useTapGesture({
    enabled: !disabled,
    hitSlop,
    maxDuration: HOLD_LIMIT_MS,
    onBegin: () => {
      pressProgress?.set(1);
    },
    onActivate: () => scheduleOnRN(onPress),
    onFinalize: () => {
      pressProgress?.set(reducedMotion ? 0 : withTiming(0, { duration: releaseDuration }));
    },
  });
}

function TapOnlyDetector({ children, ...config }: Omit<GestureProps, "onLongPress">): ReactElement {
  return <GestureDetector gesture={useDirectTapGesture(config)}>{children}</GestureDetector>;
}

function TapOrHoldDetector({
  children,
  onLongPress,
  ...config
}: GestureProps & { onLongPress: () => void }): ReactElement {
  const tap = useDirectTapGesture(config);
  const hold = useLongPressGesture({
    enabled: !config.disabled,
    hitSlop: config.hitSlop,
    minDuration: LONG_PRESS_MS,
    onActivate: () => scheduleOnRN(onLongPress),
  });
  return <GestureDetector gesture={useExclusiveGestures(hold, tap)}>{children}</GestureDetector>;
}

function TapGestureWrapper({ onLongPress, ...rest }: GestureProps): ReactElement {
  return onLongPress ? (
    <TapOrHoldDetector {...rest} onLongPress={onLongPress} />
  ) : (
    <TapOnlyDetector {...rest} />
  );
}

const buildSurfaceProps = ({
  onPress,
  onLongPress,
  disabled,
  accessibilityActions,
  onAccessibilityAction,
  testID,
  nativeID,
  accessibility,
}: {
  onPress: () => void;
  onLongPress: (() => void) | undefined;
  disabled: boolean;
  accessibilityActions: AndroidTapButtonProps["accessibilityActions"];
  onAccessibilityAction: AndroidTapButtonProps["onAccessibilityAction"];
  testID: string | undefined;
  nativeID: string | undefined;
  accessibility: Omit<
    AndroidTapButtonProps,
    | "onPress"
    | "onLongPress"
    | "feedback"
    | "disabled"
    | "dimmed"
    | "hitSlop"
    | "containerStyle"
    | "style"
    | "accessibilityActions"
    | "onAccessibilityAction"
    | "testID"
    | "nativeID"
    | "children"
  >;
}) => ({
  ...accessibility,
  accessible: true as const,
  focusable: !disabled,
  testID,
  nativeID,
  accessibilityActions: accessibilityActions ?? (onLongPress ? ACTIVATE_AND_LONG_PRESS : ACTIVATE),
  onAccessibilityAction:
    onAccessibilityAction ??
    ((event) => {
      if (disabled) return;
      if (event.nativeEvent.actionName === "activate") onPress();
      if (event.nativeEvent.actionName === "longpress") onLongPress?.();
    }),
  onClick: disabled ? undefined : onPress,
});

function AnimatedTapButton({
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
}: AndroidTapButtonProps & { feedback: "opacity" | "scale" }): ReactElement {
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
  const surfaceProps = buildSurfaceProps({
    onPress,
    onLongPress,
    disabled,
    accessibilityActions,
    onAccessibilityAction,
    testID,
    nativeID,
    accessibility,
  });
  return (
    <TapGestureWrapper
      disabled={disabled}
      hitSlop={hitSlop}
      reducedMotion={reducedMotion}
      releaseDuration={releaseDuration}
      pressProgress={pressProgress}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      <Animated.View {...surfaceProps} style={[containerStyle, style, pressedStyle]}>
        {children}
      </Animated.View>
    </TapGestureWrapper>
  );
}

/** An Android control sends a completed tap to JavaScript without a Fabric event batch. */
export function AndroidTapButton(props: AndroidTapButtonProps): ReactElement {
  if (props.feedback !== "none") {
    return <AnimatedTapButton {...props} feedback={props.feedback} />;
  }
  const {
    onPress,
    onLongPress,
    feedback: _feedback,
    disabled = false,
    dimmed: _dimmed,
    hitSlop,
    containerStyle,
    style,
    accessibilityActions,
    onAccessibilityAction,
    testID,
    nativeID,
    children,
    ...accessibility
  } = props;
  const surfaceProps = buildSurfaceProps({
    onPress,
    onLongPress,
    disabled,
    accessibilityActions,
    onAccessibilityAction,
    testID,
    nativeID,
    accessibility,
  });
  return (
    <TapGestureWrapper
      disabled={disabled}
      hitSlop={hitSlop}
      reducedMotion={false}
      releaseDuration={0}
      pressProgress={null}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      <View {...surfaceProps} style={[containerStyle, style]}>
        {children}
      </View>
    </TapGestureWrapper>
  );
}
