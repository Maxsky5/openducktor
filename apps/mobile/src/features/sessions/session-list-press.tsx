import type { ReactElement } from "react";
import { Platform, StyleSheet, View } from "react-native";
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

/** Show feedback on touch-down while the Android scroll view decides whether the touch is a tap. */
function AndroidSessionListPress({ highlight, ...props }: SessionListPressProps): ReactElement {
  const reducedMotion = useReducedMotion();
  const isHighlight = highlight !== undefined;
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
  const pressStyle = useAnimatedStyle(() => {
    const progress = pressed.get();
    if (isHighlight) return { opacity: progress };
    return reducedMotion
      ? { opacity: 1 - progress * 0.25 }
      : { transform: [{ scale: 1 - progress * 0.03 }] };
  });
  const button = <Touchable {...props} feedback="none" />;
  return (
    <GestureDetector gesture={gesture}>
      {highlight ? (
        <View style={{ backgroundColor: highlight.background, borderRadius: props.radius }}>
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: highlight.pressed, borderRadius: props.radius },
              pressStyle,
            ]}
          />
          {button}
        </View>
      ) : (
        <Animated.View style={pressStyle}>{button}</Animated.View>
      )}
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
