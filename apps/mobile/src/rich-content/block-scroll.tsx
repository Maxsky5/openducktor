import type { ReactElement } from "react";
import { Platform, ScrollView, type ScrollViewProps } from "react-native";
import { InterceptingGestureDetector, useNativeGesture } from "react-native-gesture-handler";

// The Android back swipe competes with a fast horizontal drag. Attach the gesture directly.
// The gesture library's ScrollView leaves a detached responder view per block on Android.
function AndroidBlockGesture({ children }: { children: ReactElement }) {
  const gesture = useNativeGesture({
    disallowInterruption: true,
    shouldCancelWhenOutside: false,
    disableReanimated: true,
  });
  return <InterceptingGestureDetector gesture={gesture}>{children}</InterceptingGestureDetector>;
}

export function BlockScroll(
  props: Pick<ScrollViewProps, "children" | "style" | "contentContainerStyle">,
) {
  const view = <ScrollView horizontal showsHorizontalScrollIndicator={false} {...props} />;
  return Platform.OS === "android" ? <AndroidBlockGesture>{view}</AndroidBlockGesture> : view;
}
