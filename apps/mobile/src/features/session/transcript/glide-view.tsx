import {
  type PropsWithChildren,
  type ReactElement,
  type Ref,
  useEffect,
  useImperativeHandle,
  useState,
} from "react";
import { Animated, Easing, type StyleProp, type ViewStyle } from "react-native";

/** The time and the curve of the desktop transcript slide. */
const GLIDE = { duration: 200, easing: Easing.bezier(0.23, 1, 0.32, 1), useNativeDriver: true };

export type GlideHandle = {
  /**
   * Starts the content `distance` points under its place, and glides it home. Call it in the layout
   * effect of the commit that moved the content up by `distance`, so both show in one frame.
   */
  glideFrom: (distance: number) => void;
};

/**
 * Content that glides up as one view when it grows at its bottom, as the desktop transcript does.
 * A glide renders only this view: the children keep their elements. A glide that comes during
 * another one goes on from where the content is.
 *
 * The commit moves the view down with its layout, so the start offset mounts with the new content.
 * A native translation then takes the view up by the same distance. The two stay, and cancel each
 * other at rest. Do not put the start offset in the transform: once a native animation ran on a
 * view, Android keeps its last transform over the one of a commit. Do not set the two back to zero:
 * the layout and the native translation change in different frames.
 */
export function GlideView({
  ref,
  style,
  children,
}: PropsWithChildren<{ ref: Ref<GlideHandle>; style?: StyleProp<ViewStyle> }>): ReactElement {
  const [top, setTop] = useState(0);
  const [translateY] = useState(() => new Animated.Value(0));
  useImperativeHandle(
    ref,
    () => ({ glideFrom: (distance) => setTop((current) => current + distance) }),
    [],
  );
  useEffect(() => {
    if (top === 0) return;
    // The commit is on the screen in the next frame.
    const frame = requestAnimationFrame(() => {
      Animated.timing(translateY, { ...GLIDE, toValue: -top }).start();
    });
    return () => cancelAnimationFrame(frame);
  }, [top, translateY]);
  return (
    <Animated.View style={[style, { top, transform: [{ translateY }] }]}>{children}</Animated.View>
  );
}
