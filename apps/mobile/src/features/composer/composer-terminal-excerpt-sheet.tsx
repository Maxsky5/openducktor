import {
  isPlainUnifiedDiff,
  parseTerminalLines,
  readDiffLineTone,
  type TerminalTextSegment,
  terminalColorValue,
} from "@openducktor/frontend-core/sessions/messages/terminal-text";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { type ReactElement, useMemo } from "react";
import { Text as NativeText, ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { withAlpha } from "@/theme/color-alpha";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";

const previewTextForLines = (excerpt: TerminalExcerpt): string => {
  const expectedLineCount = excerpt.lastRow - excerpt.firstRow + 1;
  const raw = excerpt.text.replace(/\r\n/g, "\n");
  if (!raw.endsWith("\n")) return raw;
  const withoutTrailingBreak = raw.slice(0, -1);
  return withoutTrailingBreak.split("\n").length === expectedLineCount ? withoutTrailingBreak : raw;
};

const keyedSegments = (
  segments: readonly TerminalTextSegment[],
): Array<{ key: string; segment: TerminalTextSegment }> => {
  let offset = 0;
  return segments.map((segment) => {
    const start = offset;
    offset += segment.text.length;
    return { key: `${start}:${segment.text.length}`, segment };
  });
};

/** Sheet showing a captured terminal excerpt styled as integrated-terminal logs with line numbers. */
export function TerminalExcerptLogSheet({
  excerpt,
  onClose,
}: {
  excerpt: TerminalExcerpt | null;
  onClose: () => void;
}): ReactElement {
  return (
    <InPlaceSheet
      visible={excerpt !== null}
      title={excerpt ? formatTerminalExcerptSource(excerpt) : "Terminal output"}
      onClose={onClose}
    >
      {excerpt ? <TerminalExcerptLogSheetBody excerpt={excerpt} /> : null}
    </InPlaceSheet>
  );
}

function TerminalExcerptLogSheetBody({ excerpt }: { excerpt: TerminalExcerpt }): ReactElement {
  const previewText = useMemo(() => previewTextForLines(excerpt), [excerpt]);
  const lines = useMemo(() => {
    const isDiff = isPlainUnifiedDiff(previewText);
    return parseTerminalLines(previewText).map((segments) => {
      if (!isDiff) return segments;
      const lineText = segments.map((segment) => segment.text).join("");
      const tone = readDiffLineTone(lineText);
      if (!tone) return segments;
      return segments.map((segment) => ({
        ...segment,
        fg: { kind: "tone" as const, tone, bright: false },
      }));
    });
  }, [previewText]);
  const name = formatTerminalExcerptName(excerpt.terminalName);
  const range = formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow);

  return (
    <View style={styles.terminalBox}>
      <View style={styles.terminalHeader}>
        <Text numberOfLines={1} style={styles.terminalHeaderName}>
          {name}
        </Text>
        <Text style={styles.terminalHeaderRange}>{range}</Text>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator
        contentContainerStyle={styles.terminalScrollContent}
      >
        <View style={styles.terminalLines}>
          {lines.map((segments, index) => (
            <TerminalLogLine
              key={excerpt.firstRow + index}
              rowNumber={excerpt.firstRow + index}
              segments={segments}
            />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

function TerminalLogLine({
  rowNumber,
  segments,
}: {
  rowNumber: number;
  segments: readonly TerminalTextSegment[];
}): ReactElement {
  return (
    <View style={styles.logRow}>
      <Text style={styles.gutter}>{rowNumber}</Text>
      <NativeText selectable style={styles.logText}>
        {segments.length === 0
          ? " "
          : keyedSegments(segments).map(({ key, segment }) => (
              <NativeText
                key={key}
                style={[
                  segment.fg ? { color: terminalColorValue(segment.fg) } : null,
                  segment.bg ? { backgroundColor: terminalColorValue(segment.bg) } : null,
                  segment.bold ? styles.bold : null,
                  segment.dim ? styles.dim : null,
                  segment.italic ? styles.italic : null,
                  segment.underline ? styles.underline : null,
                ]}
              >
                {segment.text}
              </NativeText>
            ))}
      </NativeText>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  terminalBox: {
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.desktop.terminalBorder,
    backgroundColor: theme.colors.terminalPanel,
    overflow: "hidden",
  },
  terminalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.sm,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: theme.desktop.terminalBorder,
    backgroundColor: withAlpha(theme.desktop.terminalForeground, 0.04),
  },
  terminalHeaderName: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "600",
    color: theme.desktop.terminalForeground,
  },
  terminalHeaderRange: {
    fontFamily: theme.fonts.mono.regular,
    fontSize: 11,
    color: theme.desktop.terminalMuted,
  },
  terminalScrollContent: {
    minWidth: "100%",
  },
  terminalLines: {
    paddingVertical: theme.space.sm,
    paddingHorizontal: theme.space.sm,
    gap: 1,
  },
  logRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  gutter: {
    minWidth: 24,
    textAlign: "right",
    fontFamily: theme.fonts.mono.regular,
    fontSize: 11,
    lineHeight: 18,
    color: withAlpha(theme.desktop.terminalMuted, 0.65),
  },
  logText: {
    fontFamily: theme.fonts.mono.regular,
    fontSize: 12,
    lineHeight: 18,
    color: theme.desktop.terminalForeground,
  },
  bold: { fontWeight: "700" },
  dim: { opacity: 0.6 },
  italic: { fontStyle: "italic" },
  underline: { textDecorationLine: "underline" },
}));
