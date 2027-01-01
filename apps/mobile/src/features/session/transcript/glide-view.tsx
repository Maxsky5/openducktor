import { MOTION_EASE_OUT_POINTS } from "@openducktor/theme/session-list-motion";
import {
  type PropsWithChildren,
  type ReactElement,
  type Ref,
  useEffect,
  useImperativeHandle,
  useState,
} from "react";
import {
  Animated,
  Easing,
  type EasingFunction,
  type StyleProp,
  type ViewStyle,
} from "react-native";

type GlideTiming = { readonly duration: number; readonly easing: EasingFunction };

/**
 * The style of content that glides to its new place after a commit moved it. Add the distance that
 * the content moved to `top`, in that same commit, for content to start at its old place: down is
 * positive. Null `top` is content that never moved. A change during a glide goes on from where the
 * content is, so glides add up.
 *
 * The commit moves the view with its layout, so the start offset mounts with the new content. A
 * native translation then takes the view back by the same distance. The two stay, and cancel each
 * other at rest. Do not put the start offset in the transform: once a native animation ran on a
 * view, Android keeps its last transform over the one of a commit. Do not set the two back to zero:
 * the layout and the native translation change in different frames. Do not use Reanimated. A shared
 * value, a CSS animation, or a CSS transition can come a frame before or after the mount. Each
 * frame of a layout animation mounts the newest tree, also between two commits of the list.
 */
export const useGlideStyle = (top: number | null, timing: GlideTiming) => {
  const [translateY] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (top === null) return;
    // The commit is on the screen in the next frame.
    const frame = requestAnimationFrame(() => {
      Animated.timing(translateY, { ...timing, toValue: -top, useNativeDriver: true }).start();
    });
    return () => cancelAnimationFrame(frame);
  }, [timing, top, translateY]);
  return top === null ? null : { top, transform: [{ translateY }] };
};

/** The time and the curve of the desktop transcript slide. */
const SLIDE = { duration: 200, easing: Easing.bezier(...MOTION_EASE_OUT_POINTS) };

export type GlideHandle = {
  /**
   * Starts the content `distance` points under its place, and glides it home. Call it in the layout
   * effect of the commit that moved the content up by `distance`, so both show in one frame.
   */
  glideFrom: (distance: number) => void;
};

/**
 * Content that glides up as one view when it grows at its bottom, as the desktop transcript does.
 * A glide renders only this view: the children keep their elements.
 */
export function GlideView({
  ref,
  style,
  children,
}: PropsWithChildren<{ ref: Ref<GlideHandle>; style?: StyleProp<ViewStyle> }>): ReactElement {
  const [top, setTop] = useState<number | null>(null);
  useImperativeHandle(
    ref,
    () => ({ glideFrom: (distance) => setTop((current) => (current ?? 0) + distance) }),
    [],
  );
  return <Animated.View style={[style, useGlideStyle(top, SLIDE)]}>{children}</Animated.View>;
}
