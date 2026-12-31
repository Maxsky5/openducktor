import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { requireNativeView } from "expo";
import { Platform, type NativeSyntheticEvent, type ViewProps } from "react-native";
import type { PageEvent } from "@/rich-content/isolated-page/browser-messages";

export type VideoLayout = Extract<PageEvent, { type: "layout" }>;

const Video =
  Platform.OS === "android"
    ? requireNativeView<
        ViewProps & {
          onSurface: (event: NativeSyntheticEvent<{ tag: number }>) => void;
          onPicture: (event: NativeSyntheticEvent<{ id: number }>) => void;
          onFailure: (event: NativeSyntheticEvent<{ message: string }>) => void;
        }
      >("OpenDucktorVideo")
    : null;

export function BrowserVideo({
  layout,
  onSurface,
  onPicture,
  onFailure,
}: {
  layout: SharedValue<VideoLayout | null>;
  onSurface: (tag: number) => void;
  onPicture: (id: number) => void;
  onFailure: (message: string) => void;
}) {
  const position = useAnimatedStyle(() => {
    const rect = layout.get();
    return {
      position: "absolute",
      left: rect?.left ?? 0,
      top: rect?.top ?? 0,
      width: rect?.width ?? "100%",
      height: rect?.height ?? "100%",
    };
  });
  if (!Video) return null;
  return (
    <Animated.View pointerEvents="none" style={position}>
      <Video
        style={{ flex: 1 }}
        onSurface={({ nativeEvent }) => onSurface(nativeEvent.tag)}
        onPicture={({ nativeEvent }) => onPicture(nativeEvent.id)}
        onFailure={({ nativeEvent }) => onFailure(nativeEvent.message)}
      />
    </Animated.View>
  );
}
