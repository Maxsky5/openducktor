import { requireNativeModule, requireNativeView } from "expo";
import { Platform, type ViewProps } from "react-native";

type ScrollModule = { redrawOnScroll(viewTag: number): Promise<void> };

export const RowPicture =
  Platform.OS === "android"
    ? requireNativeView<ViewProps & { sourceTag: number }>("OpenDucktorScroll")
    : null;

/**
 * Android only: the scroll view with this view tag redraws in the frame of each scroll. See the
 * README. iOS has no such module, so the call reads it only when it runs.
 */
export const redrawOnScroll = (viewTag: number): Promise<void> =>
  requireNativeModule<ScrollModule>("OpenDucktorScroll").redrawOnScroll(viewTag);
