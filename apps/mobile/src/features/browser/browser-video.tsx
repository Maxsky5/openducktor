import { requireNativeView } from "expo";
import { Platform, type NativeSyntheticEvent, type ViewProps } from "react-native";
import type { PageEvent } from "@/rich-content/isolated-page/browser-messages";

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
  layout: Extract<PageEvent, { type: "layout" }> | null;
  onSurface: (tag: number) => void;
  onPicture: (id: number) => void;
  onFailure: (message: string) => void;
}) {
  if (!Video) return null;
  return (
    <Video
      pointerEvents="none"
      style={{
        position: "absolute",
        left: layout?.left ?? 0,
        top: layout?.top ?? 0,
        width: layout?.width ?? "100%",
        height: layout?.height ?? "100%",
      }}
      onSurface={({ nativeEvent }) => onSurface(nativeEvent.tag)}
      onPicture={({ nativeEvent }) => onPicture(nativeEvent.id)}
      onFailure={({ nativeEvent }) => onFailure(nativeEvent.message)}
    />
  );
}
