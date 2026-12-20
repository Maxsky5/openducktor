import { useWindowDimensions } from "react-native";
import { usePanGesture } from "react-native-gesture-handler";
import { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { motion } from "@/theme/tokens";

/** A swipe that passes this distance or speed dismisses the toast. */
const SWIPE_DISTANCE = 48;
const SWIPE_VELOCITY = 600;
const SETTLE = { duration: 400, dampingRatio: 0.8 } as const;
const LEAVE = { duration: 180, easing: motion.easeOutCurve } as const;

type Range = [number, number];
/** A drag never reaches this offset, so the swipe never acts on it. */
const UNREACHED: Range = [-100_000, 100_000];
/**
 * Any 8-point drag moves a toast that has no vertical scroll. Otherwise a sideways drag moves it,
 * and a vertical drag first fails the swipe so that the content scrolls. The worklets plugin
 * rejects a spread in the config, and the config takes no `undefined`, so each mode sets all three.
 */
const SWIPE_OFFSETS = {
  any: { activeOffsetX: [-8, 8], activeOffsetY: [-8, 8], failOffsetY: UNREACHED },
  sideways: { activeOffsetX: [-12, 12], activeOffsetY: UNREACHED, failOffsetY: [-8, 8] },
} satisfies Record<
  "any" | "sideways",
  Record<"activeOffsetX" | "activeOffsetY" | "failOffsetY", Range>
>;

/**
 * A swipe to a side, or toward the screen edge of the toast, dismisses it. A drag away from that
 * edge resists. A short drag settles back with the speed of the finger. With `sideways`, as while
 * the stack or the toast scrolls, only a swipe to a side moves the toast, and a vertical drag
 * scrolls.
 */
export function useSwipeToDismiss(
  close: () => void,
  { edge, sideways }: { edge: "top" | "bottom"; sideways: boolean },
) {
  const { width } = useWindowDimensions();
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const offsets = SWIPE_OFFSETS[sideways ? "sideways" : "any"];
  // The vertical direction toward the edge: up for a top toast, down for a bottom toast.
  const away = edge === "top" ? -1 : 1;
  const pan = usePanGesture({
    activeOffsetX: offsets.activeOffsetX,
    activeOffsetY: offsets.activeOffsetY,
    failOffsetY: offsets.failOffsetY,
    onUpdate: (event) => {
      offsetX.set(event.translationX);
      if (sideways) return;
      const y = event.translationY;
      offsetY.set(y * away > 0 ? y : y * 0.15);
    },
    onDeactivate: (event) => {
      const { translationX, translationY, velocityX, velocityY } = event;
      const isSideways = sideways || Math.abs(translationX) > Math.abs(translationY);
      if (
        isSideways &&
        (Math.abs(translationX) > SWIPE_DISTANCE || Math.abs(velocityX) > SWIPE_VELOCITY)
      ) {
        const side = Math.sign(translationX || velocityX);
        offsetX.set(
          withTiming(side * width, LEAVE, (finished) => {
            if (finished) scheduleOnRN(close);
          }),
        );
        return;
      }
      if (
        !isSideways &&
        (translationY * away > SWIPE_DISTANCE / 2 || velocityY * away > SWIPE_VELOCITY)
      ) {
        offsetY.set(
          withTiming(away * 160, LEAVE, (finished) => {
            if (finished) scheduleOnRN(close);
          }),
        );
        return;
      }
      offsetX.set(withSpring(0, { ...SETTLE, velocity: velocityX }));
      offsetY.set(withSpring(0, { ...SETTLE, velocity: velocityY }));
    },
  });
  const swipeStyle = useAnimatedStyle(() => ({
    opacity: 1 - Math.min(Math.abs(offsetX.get()) / width, 0.6),
    transform: [{ translateX: offsetX.get() }, { translateY: offsetY.get() }],
  }));
  return { pan, swipeStyle };
}
