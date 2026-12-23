import type { ReactElement } from "react";
import {
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type Insets,
  View,
} from "react-native";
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

export const LONG_PRESS_MS = 420;
/** The opacity of a disabled control. */
export const DISABLED_OPACITY = 0.5;
export const PRESS_RELEASE_MS = 240;

type SurfaceAccessibilityProps = Pick<
  TouchableProps,
  | "accessibilityRole"
  | "accessibilityLabel"
  | "accessibilityLiveRegion"
  | "accessibilityHint"
  | "accessibilityValue"
  | "accessibilityState"
  | "testID"
  | "nativeID"
>;

type AndroidTapButtonProps = SurfaceAccessibilityProps &
  Pick<TouchableProps, "style" | "children" | "delayLongPress"> & {
    feedback: "none" | "opacity" | "scale";
    disabled?: boolean | undefined;
    dimmed?: boolean | undefined;
    hitSlop?: number | Insets | undefined;
    accessibilityActions: readonly AccessibilityActionInfo[];
    onAccessibilityAction: (event: AccessibilityActionEvent) => void;
    onPress: () => void;
    onLongPress?: (() => void) | undefined;
    onPressIn?: (() => void) | undefined;
    onPressCancel?: (() => void) | undefined;
  };

type SurfaceProps = SurfaceAccessibilityProps & {
  accessible: true;
  focusable: boolean;
  accessibilityActions: readonly AccessibilityActionInfo[];
  onAccessibilityAction: (event: AccessibilityActionEvent) => void;
  onClick: (() => void) | undefined;
};

type GestureBase = {
  disabled: boolean;
  delayLongPress: number;
  hitSlop: number | Insets | undefined;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  onPressIn: (() => void) | undefined;
  onPressCancel: (() => void) | undefined;
};

type GestureProps = GestureBase & {
  reducedMotion: boolean;
  releaseDuration: number;
  pressProgress: SharedValue<number> | null;
  children: ReactElement;
};

const HOLD_LIMIT_MS = 0x7fff_ffff;

function useDirectTapGesture({
  disabled,
  hitSlop,
  reducedMotion,
  releaseDuration,
  pressProgress,
  onPress,
  onPressIn,
  onPressCancel,
}: Omit<GestureProps, "children" | "onLongPress">) {
  return useTapGesture({
    enabled: !disabled,
    hitSlop,
    maxDuration: HOLD_LIMIT_MS,
    onBegin: () => {
      pressProgress?.set(1);
      if (onPressIn) scheduleOnRN(onPressIn);
    },
    onActivate: () => scheduleOnRN(onPress),
    onFinalize: (event) => {
      if (event.canceled && onPressCancel) scheduleOnRN(onPressCancel);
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
    minDuration: config.delayLongPress,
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

function AnimatedTapButton({
  feedback,
  dimmed,
  style,
  surfaceProps,
  gestureBase,
  children,
}: {
  feedback: "opacity" | "scale";
  dimmed: boolean;
  style: TouchableProps["style"];
  surfaceProps: SurfaceProps;
  gestureBase: GestureBase;
  children: TouchableProps["children"];
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const releaseDuration = feedback === "scale" ? 80 : PRESS_RELEASE_MS;
  const baseOpacity = dimmed ? DISABLED_OPACITY : 1;
  const pressProgress = useSharedValue(0);
  const pressedStyle = useAnimatedStyle(() => {
    const pressed = pressProgress.get();
    if (feedback === "opacity") return { opacity: baseOpacity * (1 - pressed * 0.6) };
    return reducedMotion
      ? { opacity: baseOpacity * (1 - pressed * 0.25) }
      : { transform: [{ scale: 1 - pressed * 0.03 }] };
  });
  return (
    <TapGestureWrapper
      {...gestureBase}
      reducedMotion={reducedMotion}
      releaseDuration={releaseDuration}
      pressProgress={pressProgress}
    >
      <Animated.View {...surfaceProps} style={[style, pressedStyle]}>
        {children}
      </Animated.View>
    </TapGestureWrapper>
  );
}

/** An Android control sends a completed tap to JavaScript without a Fabric event batch. */
export function AndroidTapButton({
  onPress,
  onLongPress,
  onPressIn,
  onPressCancel,
  delayLongPress = LONG_PRESS_MS,
  feedback,
  disabled = false,
  dimmed = false,
  hitSlop,
  style,
  accessibilityActions,
  onAccessibilityAction,
  testID,
  nativeID,
  children,
  ...accessibility
}: AndroidTapButtonProps): ReactElement {
  const surfaceProps: SurfaceProps = {
    ...accessibility,
    accessible: true,
    focusable: !disabled,
    testID,
    nativeID,
    accessibilityActions,
    onAccessibilityAction,
    onClick: disabled ? undefined : onPress,
  };
  const gestureBase: GestureBase = {
    disabled,
    hitSlop,
    onPress,
    onLongPress,
    onPressIn,
    onPressCancel,
    delayLongPress,
  };
  if (feedback !== "none") {
    return (
      <AnimatedTapButton
        feedback={feedback}
        dimmed={dimmed}
        style={style}
        surfaceProps={surfaceProps}
        gestureBase={gestureBase}
      >
        {children}
      </AnimatedTapButton>
    );
  }
  return (
    <TapGestureWrapper
      {...gestureBase}
      reducedMotion={false}
      releaseDuration={0}
      pressProgress={null}
    >
      <View {...surfaceProps} style={style}>
        {children}
      </View>
    </TapGestureWrapper>
  );
}
