import { requireNativeView } from "expo";
import type { ReactElement } from "react";
import { Platform, StyleSheet, View, type ViewProps } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  useManualGesture,
} from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Touchable, type TouchableProps } from "@/ui/touchable";

const DRAG_DISTANCE = 8;

type SessionListPressProps = Omit<TouchableProps, "feedback"> & {
  highlight?: { background: string; pressed: string };
};

const ScrollRowPress =
  Platform.OS === "android"
    ? requireNativeView<ViewProps & { feedbackEnabled: boolean; reduceMotion: boolean }>(
        "OpenDucktorScroll",
        "ScrollRowPress",
      )
    : View;

function AndroidSessionListPress({ highlight, ...props }: SessionListPressProps): ReactElement {
  return highlight ? (
    <AndroidSessionGroupPress {...props} highlight={highlight} />
  ) : (
    <AndroidSessionRowPress {...props} />
  );
}

function AndroidSessionRowPress(props: Omit<TouchableProps, "feedback">): ReactElement {
  const reduceMotion = useReducedMotion();
  return (
    <ScrollRowPress feedbackEnabled={!props.disabled} reduceMotion={reduceMotion}>
      <Touchable {...props} feedback="none" />
    </ScrollRowPress>
  );
}

/** Show feedback on touch-down while the Android scroll view decides whether the touch is a tap. */
function AndroidSessionGroupPress({
  highlight,
  ...props
}: SessionListPressProps & {
  highlight: NonNullable<SessionListPressProps["highlight"]>;
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const pressed = useSharedValue(0);
  const released = useSharedValue(false);
  const start = useSharedValue({ x: 0, y: 0 });
  const gesture = useManualGesture({
    enabled: !props.disabled,
    onTouchesDown: (event) => {
      const touch = event.changedTouches[0];
      if (!touch || event.numberOfTouches !== 1) {
        GestureStateManager.fail(event.handlerTag);
        return;
      }
      start.set({ x: touch.absoluteX, y: touch.absoluteY });
      released.set(false);
      pressed.set(1);
    },
    onTouchesMove: (event) => {
      const touch = event.changedTouches[0];
      const { x, y } = start.get();
      if (
        touch &&
        (Math.abs(touch.absoluteX - x) > DRAG_DISTANCE ||
          Math.abs(touch.absoluteY - y) > DRAG_DISTANCE)
      ) {
        GestureStateManager.fail(event.handlerTag);
      }
    },
    onTouchesUp: (event) => {
      released.set(true);
      pressed.set(reducedMotion ? 0 : withTiming(0, { duration: 120 }));
      GestureStateManager.fail(event.handlerTag);
    },
    onFinalize: () => {
      if (!released.get()) pressed.set(0);
    },
  });
  const pressStyle = useAnimatedStyle(() => ({ opacity: pressed.get() }));
  return (
    <GestureDetector gesture={gesture}>
      <View style={{ backgroundColor: highlight.background, borderRadius: props.radius }}>
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: highlight.pressed, borderRadius: props.radius },
            pressStyle,
          ]}
        />
        <Touchable {...props} feedback="none" />
      </View>
    </GestureDetector>
  );
}

function NativeSessionListPress({
  highlight,
  style,
  ...props
}: SessionListPressProps): ReactElement {
  return (
    <Touchable
      {...props}
      feedback={highlight ? "highlight" : "scale"}
      style={highlight ? [style, { backgroundColor: highlight.background }] : style}
    />
  );
}

export const SessionListPress =
  Platform.OS === "android" ? AndroidSessionListPress : NativeSessionListPress;
