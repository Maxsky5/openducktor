import type { PhrasingContent } from "mdast";
import {
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Platform,
  Text,
  View,
  StyleSheet as NativeStyles,
  type TextProps,
  type TextStyle,
  type TextLayoutEvent,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { graphemeBreaks } from "@/platform/grapheme-segmenter";
import { monoWeight, sansWeight } from "@/theme/tokens";
import { useNativeParagraphKey } from "@/ui/use-native-paragraph-key";
import { useFontScale, usePaneWidth } from "@/ui/window-metrics";
import { useSessionLinks } from "../links/session-links";
import { createHostContentCache } from "../lru-cache";
import {
  codeMeasurements,
  edgeSpacing,
  inlineParagraph,
  inlineCodeLines,
  isInlineCode,
  type InlineFormat,
  type InlineParagraph,
  type InlineRun,
} from "./inline-code-layout";
import { type MarkdownVariant, useMarkdownContext } from "./markdown-context";

const INSET = 0.34;
type Widths = ReadonlyMap<number, number>;
const EMPTY_WIDTHS: Widths = new Map();
const ANDROID = Platform.OS === "android";

type NativeLines = Readonly<TextLayoutEvent["nativeEvent"]["lines"]>;
type Measurements = {
  key: string;
  /** True when the lines are of the paragraph of `key`, not of the text that the view held before. */
  hasLines: boolean;
  /** The native lines up to the last code box. */
  lines: NativeLines;
  /** The width of each session chip, by its start in the text. */
  widths: Widths;
};
const NOT_MEASURED: Measurements = {
  key: "",
  hasLines: false,
  lines: [],
  widths: EMPTY_WIDTHS,
};
/**
 * The measurements of paragraphs with inline code. A row that mounts again draws its code boxes in
 * its first frame, not after the native text layout.
 */
const measuredParagraphs = createHostContentCache<string, Measurements>(512);

/**
 * The native measurements that place the code boxes. The pane width stands for the width of the
 * paragraph: the paragraph measures itself again on mount, so another width corrects the boxes.
 */
function useMeasurements(paragraph: InlineParagraph, style: TextStyle) {
  "use no memo";
  const { streaming } = useMarkdownContext();
  const fontScale = useFontScale();
  const paneWidth = usePaneWidth();
  const { fontFamily, fontWeight, fontStyle, fontSize, lineHeight, letterSpacing, textAlign } =
    style;
  const font = `${fontFamily}|${fontWeight}|${fontStyle}|${fontSize}|${lineHeight}|${letterSpacing}|${textAlign}`;
  const { codeEnd, runs } = paragraph;
  const key = useMemo(
    () => (codeEnd === 0 ? NOT_MEASURED.key : JSON.stringify([font, fontScale, paneWidth, runs])),
    [codeEnd, font, fontScale, paneWidth, runs],
  );
  const [state, setState] = useState(() => measuredParagraphs.get(key) ?? NOT_MEASURED);
  // Streamed text keeps the boxes of the text before it until the native layout reports.
  const measured = state.key === key ? state : (measuredParagraphs.get(key) ?? state);
  useEffect(() => {
    if (!streaming && state.key === key && state.hasLines) {
      measuredParagraphs.set(key, state);
    }
  }, [key, state, streaming]);
  const measureLines = useCallback(
    (event: TextLayoutEvent) => {
      const native = event.nativeEvent.lines;
      setState((previous) => {
        const base = previous.key === key ? previous : measured;
        const lines = codeMeasurements(base.lines, native, codeEnd);
        return base === previous && base.hasLines && lines === base.lines
          ? previous
          : { ...base, key, hasLines: true, lines };
      });
    },
    [codeEnd, key, measured],
  );
  const measureChip = useCallback(
    (start: number, width: number) => {
      setState((previous) => {
        // A chip can report before the lines, so lines of the text before stay marked as such.
        const base =
          previous.key === key
            ? previous
            : { ...measured, key, hasLines: measured.key === key && measured.hasLines };
        return base.widths.get(start) === width
          ? base
          : { ...base, widths: new Map(base.widths).set(start, width) };
      });
    },
    [key, measured],
  );
  return { lines: measured.lines, widths: measured.widths, measureLines, measureChip };
}

type MarkdownTextProps = Pick<TextProps, "selectable" | "accessibilityRole" | "style"> & {
  nodes: readonly PhrasingContent[];
  typography: { fontSize: number; lineHeight: number };
  open?: string | null;
  close?: string | null;
};

export function MarkdownText({
  nodes,
  style,
  typography,
  open,
  close,
  ...props
}: MarkdownTextProps): ReactElement {
  "use no memo";
  const { definitions, appearance, openLink } = useMarkdownContext();
  const sessionLinks = useSessionLinks();
  const chips = sessionLinks !== null;
  const paragraph = useMemo(
    () => inlineParagraph(nodes, definitions, { chips, android: ANDROID }, open, close),
    [nodes, definitions, chips, open, close],
  );
  const size = typography.fontSize * 0.89;
  const em = size * useFontScale();
  // Android scales letter spacing with the font. iOS takes the spacing in points.
  const spacing = (ANDROID ? size : em) * INSET;
  const { lines, widths, measureLines, measureChip } = useMeasurements(
    paragraph,
    NativeStyles.flatten([style, typography]) ?? {},
  );

  const children = paragraph.runs.map((run) => {
    const { start, format, chip, text, before, after, lendsBefore, lendsAfter } = run;
    if (chip && sessionLinks) {
      const content = sessionLinks.renderChip(chip.address, chip.title);
      return (
        <View
          key={start}
          style={[
            styles.sessionChip,
            { paddingLeft: before * em * INSET, paddingRight: after * em * INSET },
          ]}
        >
          <View onLayout={(e) => measureChip(start, e.nativeEvent.layout.width)}>{content}</View>
        </View>
      );
    }
    return (
      <RunText
        key={start}
        {...format}
        text={text}
        size={size}
        spacing={spacing}
        variant={appearance.variant}
        before={before}
        after={after}
        lendsBefore={lendsBefore}
        lendsAfter={lendsAfter}
        openLink={openLink}
      />
    );
  });

  return (
    <Paragraph
      {...props}
      paragraph={paragraph}
      lines={lines}
      widths={widths}
      onTextLayout={paragraph.codeEnd > 0 ? measureLines : undefined}
      em={em}
      size={size}
      style={[style, typography]}
    >
      {children}
    </Paragraph>
  );
}

type TextPartProps = InlineFormat & {
  text: string;
  size: number;
  variant: MarkdownVariant;
};

type RunTextProps = TextPartProps &
  Pick<InlineRun, "before" | "after" | "lendsBefore" | "lendsAfter"> & {
    openLink: (url: string) => void;
    spacing: number;
  };

const RunText = memo(function RunText({
  text,
  size,
  variant,
  openLink,
  spacing,
  before,
  after,
  lendsBefore,
  lendsAfter,
  ...format
}: RunTextProps): ReactNode {
  "use no memo";
  // Keep the outer Text's children as elements even before the first code span closes.
  // React Native changes the text context wrapper for an array of plain strings.
  if (!before && !after && Object.keys(format).length === 0) return text;
  const link = format.link;
  return (
    <Text
      style={runStyle(format, size, variant)}
      accessibilityRole={link !== undefined ? "link" : undefined}
      onPress={link !== undefined ? () => openLink(link) : undefined}
    >
      {spaced(text, spacing, { before, after, lendsBefore, lendsAfter })}
    </Text>
  );
});

// Use the original first and last graphemes. Adding spacer characters changes what users copy.
function spaced(
  text: string,
  spacing: number,
  insets: Pick<InlineRun, "before" | "after" | "lendsBefore" | "lendsAfter">,
): ReactNode {
  const { before, after } = insets;
  if (!before && !after) return text;
  let first = 1;
  let last = text.length - 1;
  if (/\P{ASCII}/u.test(text)) {
    first = text.length;
    for (const offset of graphemeBreaks(text)) {
      first = Math.min(first, offset);
      last = offset;
      if (!after) break;
    }
  }
  if (first === text.length) {
    return <Text style={{ letterSpacing: spacing * (before + after) }}>{text}</Text>;
  }
  return edgeSpacing(text, first, last, insets).map(({ start, text: part, insets: count }) =>
    count === 0 ? (
      part
    ) : (
      <Text key={start} style={{ letterSpacing: spacing * count }}>
        {part}
      </Text>
    ),
  );
}

function runStyle(format: InlineFormat, size: number, variant: MarkdownVariant) {
  return [
    (format.link !== undefined || format.footnote) && styles.link,
    format.bold && styles.strong,
    format.italic && styles.emphasis,
    format.strike && styles.delete,
    format.footnote && FOOTNOTE_SIZE[variant],
    format.code && styles.mono,
    isInlineCode(format) && [styles.code, { fontSize: size, letterSpacing: -size * 0.012 }],
  ];
}

// Nested native Text backgrounds are square. Let the selectable paragraph choose the
// line breaks and use the same fonts in a noninteractive layer behind the code.
function Paragraph({
  style,
  paragraph,
  lines,
  widths,
  em,
  size,
  children,
  ...props
}: TextProps & {
  paragraph: InlineParagraph;
  lines: NativeLines;
  widths: Widths;
  em: number;
  size: number;
}): ReactElement {
  "use no memo";
  const paragraphKey = useNativeParagraphKey();
  const { appearance } = useMarkdownContext();
  const inset = em * INSET;
  const { fontFamily, fontWeight, fontStyle, fontSize, letterSpacing } =
    NativeStyles.flatten(style) ?? {};
  const font = useMemo(
    () => ({ fontFamily, fontWeight, fontStyle, fontSize, letterSpacing }),
    [fontFamily, fontWeight, fontStyle, fontSize, letterSpacing],
  );
  return (
    <View style={isInlineCode(paragraph.runs[0]?.format) ? { marginLeft: inset } : undefined}>
      {paragraph.codeEnd > 0 ? (
        <View
          style={NativeStyles.absoluteFill}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {inlineCodeLines(lines, paragraph).map(({ line, parts }) => {
            if (parts.some(({ run }) => run.chip && !widths.has(run.start))) return null;
            const first = parts[0];
            const left = line.x - (first?.first && isInlineCode(first.run.format) ? inset : 0);
            return (
              <View
                key={line.y}
                style={[
                  styles.backgroundLine,
                  { left, width: line.width + 2 * inset, top: line.y, height: line.height },
                ]}
              >
                {parts.map(({ run, start, ...part }) =>
                  run.chip ? (
                    <View key={start} style={{ width: widths.get(run.start) }} />
                  ) : (
                    <BackgroundPart
                      key={start}
                      {...run.format}
                      {...part}
                      font={font}
                      size={size}
                      variant={appearance.variant}
                      em={em}
                    />
                  ),
                )}
              </View>
            );
          })}
        </View>
      ) : null}
      <Text key={paragraphKey} {...props} style={style}>
        {children}
      </Text>
    </View>
  );
}

type BackgroundPartProps = TextPartProps & {
  font: TextStyle;
  em: number;
  first: boolean;
  last: boolean;
  extraInsets: number;
};

// Use primitive run props and a stable font so appending text does not measure finished runs again.
const BackgroundPart = memo(function BackgroundPart({
  text,
  first,
  last,
  font,
  variant,
  em,
  size,
  extraInsets,
  ...format
}: BackgroundPartProps): ReactElement {
  "use no memo";
  const inset = em * INSET;
  const label = (
    <Text
      numberOfLines={1}
      style={[
        font,
        runStyle(format, size, variant),
        styles.measure,
        extraInsets ? { marginRight: extraInsets * inset } : null,
      ]}
    >
      {text}
    </Text>
  );
  if (!isInlineCode(format)) return label;
  const left = first ? inset : 0;
  const right = last ? inset : 0;
  return (
    <View
      style={[
        styles.codeBox,
        {
          paddingVertical: em * 0.13,
          paddingLeft: left,
          paddingRight: right,
          borderTopLeftRadius: left,
          borderBottomLeftRadius: left,
          borderTopRightRadius: right,
          borderBottomRightRadius: right,
        },
      ]}
    >
      {label}
    </View>
  );
});

const FOOTNOTE_SIZE = {
  document: { fontSize: 11 },
  compact: { fontSize: 10 },
} as const satisfies Record<MarkdownVariant, TextStyle>;

const styles = StyleSheet.create((theme, rt) => ({
  // `prose strong`: weight 600 in the color of the text around it.
  strong: sansWeight("semibold"),
  emphasis: { fontStyle: "italic" },
  delete: { textDecorationLine: "line-through" },
  mono: { ...monoWeight("medium"), fontStyle: "normal" },
  backgroundLine: {
    position: "absolute",
    direction: "ltr",
    flexDirection: "row",
    alignItems: "center",
  },
  measure: { opacity: 0 },
  codeBox: { maxHeight: "90%", backgroundColor: theme.desktop.inlineCodeBackground },
  code: { color: theme.desktop.inlineCodeForeground },
  // Inline views sit on the baseline. Center the chip within the iOS attachment so the
  // first line contains both rounded ends. Android positions its label from the top.
  sessionChip: {
    marginHorizontal: theme.space.xs,
    height: ANDROID ? 14 + 8 * (rt.fontScale - 1) : 16 * rt.fontScale,
    justifyContent: ANDROID ? "flex-start" : "center",
  },
  // The desktop link: `text-foreground underline decoration-muted-foreground`, with the
  // `prose a` weight 500.
  link: {
    ...sansWeight("medium"),
    color: theme.desktop.foreground,
    textDecorationLine: "underline",
    textDecorationColor: theme.desktop.mutedForeground,
  },
}));
