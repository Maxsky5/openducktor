import { type ReactElement, useState } from "react";
import { View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import { MARKDOWN_BODY } from "@/rich-content/markdown/markdown-context";
import { MarkdownView } from "@/rich-content/markdown/markdown-view";
import { useAppTheme } from "@/theme/app-theme-context";
import { citationAccent } from "@/theme/citation-colors";
import { sansWeight } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

/** The line height of compact quote text, so a folded quote ends on a whole line. */
const LINE_HEIGHT = MARKDOWN_BODY.compact.lineHeight;
/** A folded quote shows four lines. */
const FOLDED_LINES = 4;

/**
 * The Markdown of a cited passage in muted text, with a bar at its start edge, as the desktop
 * quote. A long quote folds on a whole line with a fade into `background`, the color behind it,
 * until the user expands it.
 */
export function CitationQuote({
  markdown,
  background,
  foldedLines = FOLDED_LINES,
}: {
  markdown: string;
  /** The opaque color behind the quote. */
  background: string;
  /** The number of quote lines that a folded quote shows, or null where the whole quote shows. */
  foldedLines?: number | null;
}): ReactElement {
  const theme = useAppTheme();
  const [height, setHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const foldedHeight = foldedLines === null ? null : foldedLines * LINE_HEIGHT;
  const overflows = foldedHeight !== null && height > foldedHeight + LINE_HEIGHT / 2;
  const folded = overflows && !expanded;
  return (
    <View style={styles.quote}>
      <View style={styles.bar} />
      <View style={folded ? { maxHeight: foldedHeight, overflow: "hidden" } : null}>
        <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <MarkdownView markdown={markdown} variant="compact" muted />
        </View>
        {folded ? (
          <Svg style={styles.fade} pointerEvents="none" width="100%" height={LINE_HEIGHT}>
            <Defs>
              <LinearGradient id="citation-quote-fade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={background} stopOpacity={0} />
                <Stop offset="1" stopColor={background} stopOpacity={1} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height={LINE_HEIGHT} fill="url(#citation-quote-fade)" />
          </Svg>
        ) : null}
      </View>
      {overflows ? (
        <Touchable
          feedback="opacity"
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.toggle}
          hitSlop={8}
        >
          <Text style={styles.toggleText}>{expanded ? "Show less" : "Show all"}</Text>
          <View style={expanded ? styles.flipped : undefined}>
            <Icon name="chevron-down" size={13} colorValue={theme.desktop.mutedForeground} />
          </View>
        </Touchable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  quote: { paddingLeft: theme.space.md },
  bar: {
    position: "absolute",
    left: 0,
    top: 2,
    bottom: 2,
    width: 2,
    borderRadius: 1,
    backgroundColor: citationAccent(theme),
  },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 2,
    minHeight: 24,
  },
  toggleText: {
    ...sansWeight("medium"),
    fontSize: 12,
    lineHeight: 16,
    color: theme.desktop.mutedForeground,
  },
  flipped: { transform: [{ rotate: "180deg" }] },
}));
