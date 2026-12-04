import { useFocusEffect } from "expo-router";
import { memo, type ReactElement, useCallback, useMemo, useState } from "react";
import { type LayoutChangeEvent, Platform, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { type RayPath, rayPath, rayPointAt } from "./border-ray-path";

/** The desktop `BorderRay` defaults: `strokeWidth={2.6}` and `rayLengthRatio={0.12}`, one turn in 3 s. */
const STROKE_WIDTH = 2.6;
const TURN_MS = 3000;
/** The length of one segment of the ray. Short segments follow the rounded corners closely. */
const SEGMENT_LENGTH = 6;
const MAX_SEGMENTS = 32;
const ANDROID_RAY_UPDATES_PER_SECOND = 30;

type Size = { width: number; height: number };

/**
 * The desktop `BorderRay`: a light that runs around a card while an agent works, such as the
 * composer card or a board card with a running session. The ray is a chain of short round
 * segments that follow the edge. Only their transforms change, on the UI thread,
 * so the ray draws no picture again. It runs only while its screen has focus. The ray stays
 * still when paused or when the system requests reduced motion.
 *
 * A blur stops the ray and a focus starts it again, with no render.
 */
export const BorderRay = memo(function BorderRay({
  color,
  radius,
  paused = false,
  turnMs = TURN_MS,
  strokeWidth = STROKE_WIDTH,
}: {
  color: string;
  radius: number;
  paused?: boolean;
  turnMs?: number | undefined;
  strokeWidth?: number | undefined;
}): ReactElement {
  const [size, setSize] = useState<Size | null>(null);
  const onLayout = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout;
    setSize((current) =>
      current && Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5
        ? current
        : { width, height },
    );
  };
  return (
    <View
      style={styles.fill}
      pointerEvents="none"
      onLayout={onLayout}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {size ? (
        <RaySegments
          path={rayPath(size, radius)}
          color={color}
          paused={paused}
          turnMs={turnMs}
          strokeWidth={strokeWidth}
        />
      ) : null}
    </View>
  );
});

function RaySegments({
  path,
  color,
  paused,
  turnMs,
  strokeWidth,
}: {
  path: RayPath;
  color: string;
  paused: boolean;
  turnMs: number;
  strokeWidth: number;
}): ReactElement {
  const still = useReducedMotion() || paused;
  const head = useSharedValue(0);
  const steps = Math.max(1, Math.round((turnMs / 1000) * ANDROID_RAY_UPDATES_PER_SECOND));
  const distancePerUpdate = Platform.OS === "android" ? path.perimeter / steps : null;
  const drawnHead = useDerivedValue(() => {
    const position = head.get();
    return distancePerUpdate === null
      ? position
      : Math.floor(position / distancePerUpdate) * distancePerUpdate;
  });
  useFocusEffect(
    useCallback(() => {
      // The ray starts again at the start of the edge. Reading where it stopped would make the
      // JavaScript thread wait for the UI thread, which is busy while a sheet closes.
      head.set(0);
      if (still) return;
      head.set(
        withRepeat(
          withTiming(path.perimeter, { duration: turnMs, easing: Easing.linear }),
          -1,
          false,
        ),
      );
      return () => cancelAnimation(head);
    }, [head, path.perimeter, still, turnMs]),
  );
  const count = Math.min(MAX_SEGMENTS, Math.max(1, Math.ceil(path.rayLength / SEGMENT_LENGTH)));
  const step = path.rayLength / count;
  const segments = useMemo(() => Array.from({ length: count }, (_, index) => index), [count]);
  return (
    <>
      {segments.map((index) => (
        <RaySegment
          key={index}
          head={drawnHead}
          path={path}
          // Each segment covers its step and reaches half a stroke into its neighbors, so the
          // segments meet as one line.
          back={index * step + step / 2}
          length={step + strokeWidth}
          color={color}
          strokeWidth={strokeWidth}
        />
      ))}
    </>
  );
}

function RaySegment({
  head,
  path,
  back,
  length,
  color,
  strokeWidth,
}: {
  head: SharedValue<number>;
  path: RayPath;
  /** The distance from the head of the ray to the middle of this segment. */
  back: number;
  length: number;
  color: string;
  strokeWidth: number;
}): ReactElement {
  const motion = useAnimatedStyle(() => {
    const point = rayPointAt(path, head.get() - back);
    return {
      transform: [
        { translateX: point.x - length / 2 },
        { translateY: point.y - strokeWidth / 2 },
        { rotate: `${point.angle}rad` },
      ],
    };
  });
  return (
    <Animated.View
      style={[
        styles.segment,
        {
          width: length,
          height: strokeWidth,
          borderRadius: strokeWidth / 2,
          backgroundColor: color,
        },
        motion,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  fill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  segment: { position: "absolute", top: 0, left: 0 },
});
