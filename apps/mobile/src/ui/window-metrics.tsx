import { createContext, type PropsWithChildren, type ReactElement, use } from "react";
import { useWindowDimensions } from "react-native";
import { breakpoints } from "@/theme/unistyles";

/** A window lower than this is a phone in landscape. Its content needs all the height it can get. */
const COMPACT_HEIGHT = 500;

const PaneWidthContext = createContext<number | null>(null);
const FontScaleContext = createContext<number | null>(null);
const WideLayoutContext = createContext<boolean | null>(null);
const CompactHeightContext = createContext<boolean | null>(null);

/**
 * Shares derived window metrics from one `useWindowDimensions` listener at the root, so list rows
 * and leaf controls add no dimension listeners and re-render only when the value they read changes.
 */
export function WindowMetricsProvider({ children }: PropsWithChildren): ReactElement {
  const { width, height, fontScale } = useWindowDimensions();
  const wide = width >= breakpoints.md && height >= COMPACT_HEIGHT;
  const compactHeight = height < COMPACT_HEIGHT;
  return (
    <PaneWidthContext value={Math.round(width)}>
      <FontScaleContext value={fontScale}>
        <WideLayoutContext value={wide}>
          <CompactHeightContext value={compactHeight}>{children}</CompactHeightContext>
        </WideLayoutContext>
      </FontScaleContext>
    </PaneWidthContext>
  );
}

/** Gives the text of a pane, such as the transcript next to a side panel, the width of that pane. */
export function PaneWidthProvider({
  value,
  children,
}: PropsWithChildren<{ value: number }>): ReactElement {
  return <PaneWidthContext value={value}>{children}</PaneWidthContext>;
}

/** The width in whole points of the pane around, or of the window outside a narrower pane. */
export const usePaneWidth = (): number => {
  const width = use(PaneWidthContext);
  if (width === null) {
    throw new Error("usePaneWidth needs a WindowMetricsProvider above it.");
  }
  return width;
};

/** The current system font scale. Consumers re-render only when `fontScale` changes. */
export const useFontScale = (): number => {
  const fontScale = use(FontScaleContext);
  if (fontScale === null) {
    throw new Error("useFontScale needs a WindowMetricsProvider above it.");
  }
  return fontScale;
};

/**
 * True from the `md` breakpoint on a window with room in both directions, as on a tablet. Screens
 * then show two panes side by side, such as a list and its selected item.
 */
export const useWideLayout = (): boolean => {
  const wide = use(WideLayoutContext);
  if (wide === null) {
    throw new Error("useWideLayout needs a WindowMetricsProvider above it.");
  }
  return wide;
};

/**
 * True for a low window, such as a phone in landscape. The navigation then moves to a rail on
 * the left edge, and screens move side information to the right edge, so the content keeps the
 * height.
 */
export const useCompactHeight = (): boolean => {
  const compactHeight = use(CompactHeightContext);
  if (compactHeight === null) {
    throw new Error("useCompactHeight needs a WindowMetricsProvider above it.");
  }
  return compactHeight;
};
