import type { ViewStyle } from "react-native";
import { type CSSStyle, useReducedMotion } from "react-native-reanimated";
import { useIsScreenActive } from "@/navigation/swipe-back";

/**
 * The style of an endless CSS animation, such as a turning loader or a pulse. Reduced motion
 * removes the animation. The animation pauses while a sheet or another screen covers its screen:
 * each animation step draws a new frame of the window, and on a busy device that drawing takes CPU
 * time from the JavaScript of the next tap. It wakes as soon as a swipe-back reveals the screen.
 */
export const useEndlessAnimation = (style: CSSStyle<ViewStyle>): CSSStyle<ViewStyle> | null => {
  const reducedMotion = useReducedMotion();
  const active = useIsScreenActive();
  if (reducedMotion) return null;
  return active ? style : { ...style, animationPlayState: "paused" };
};
