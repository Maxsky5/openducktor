import type { PhrasingContent } from "mdast";
import { memo, type ReactElement, type ReactNode, useCallback, useMemo, useState } from "react";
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
import { useFontScale } from "@/ui/window-metrics";
import { useSessionLinks } from "../links/session-links";
import {
  codeMeasurements,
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
  const [widths, setWidths] = useState<Widths>(EMPTY_WIDTHS);
  const measureChip = useCallback((start: number, width: number) => {
    setWidths((prev) => (prev.get(start) === width ? prev : new Map(prev).set(start, width)));
  }, []);

  const children = paragraph.runs.map((run) => {
    const { start, format, chip, text, before, after } = run;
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
        openLink={openLink}
      />
    );
  });

  return (
    <Paragraph
      {...props}
      paragraph={paragraph}
      widths={widths}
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
  Pick<InlineRun, "before" | "after"> & {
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
      {spaced(text, spacing * before, spacing * after)}
    </Text>
  );
});

// Use the original first and last graphemes. Adding spacer characters changes what users copy.
function spaced(text: string, before: number, after: number): ReactNode {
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
  if (first === text.length) return <Text style={{ letterSpacing: before + after }}>{text}</Text>;
  return (
    <>
      {before ? <Text style={{ letterSpacing: before }}>{text.slice(0, first)}</Text> : null}
      {text.slice(before ? first : 0, after ? last : text.length)}
      {after ? <Text style={{ letterSpacing: after }}>{text.slice(last)}</Text> : null}
    </>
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
  widths,
  em,
  size,
  children,
  ...props
}: TextProps & {
  paragraph: InlineParagraph;
  widths: Widths;
  em: number;
  size: number;
}): ReactElement {
  "use no memo";
  const [lines, setLines] = useState<NativeLines>([]);
  const paragraphKey = useNativeParagraphKey();
  const { codeEnd } = paragraph;
  const measure = useCallback(
    (event: TextLayoutEvent) => {
      const next = codeMeasurements(lines, event.nativeEvent.lines, codeEnd);
      if (next !== lines) setLines(next);
    },
    [codeEnd, lines],
  );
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
      {codeEnd > 0 ? (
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
      <Text
        key={paragraphKey}
        {...props}
        style={style}
        onTextLayout={codeEnd ? measure : undefined}
      >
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
