import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MarkdownView } from "@/rich-content/markdown/markdown-view";
import { citationAccent } from "@/theme/citation-colors";

/**
 * The Markdown of a cited passage in muted text, with a bar at its start edge, as the desktop
 * quote.
 */
export function CitationQuote({ markdown }: { markdown: string }): ReactElement {
  return (
    <View style={styles.quote}>
      <View style={styles.bar} />
      <MarkdownView markdown={markdown} variant="compact" muted />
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
}));
