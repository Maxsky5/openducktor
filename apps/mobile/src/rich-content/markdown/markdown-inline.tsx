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
import { segmentGraphemes } from "@/platform/grapheme-segmenter";
import { monoWeight, sansWeight } from "@/theme/tokens";
import { useFontScale } from "@/ui/window-metrics";
import { useSessionLinks } from "../links/session-links";
import {
  inlineParagraph,
  isCode,
  inlineCodeLines,
  type InlineFormat,
  type InlineParagraph,
  type InlineRun,
} from "./inline-code-layout";
import { type MarkdownVariant, useMarkdownContext } from "./markdown-context";

const INSET = 0.34;
type Widths = ReadonlyMap<number, number>;
const EMPTY_WIDTHS: Widths = new Map();
const ANDROID = Platform.OS === "android";

type NativeLines = TextLayoutEvent["nativeEvent"]["lines"];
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
          {paragraph.hasCode ? (
            <View onLayout={(e) => measureChip(start, e.nativeEvent.layout.width)}>{content}</View>
          ) : (
            content
          )}
        </View>
      );
    }
    if (!before && !after && Object.keys(format).length === 0) return text;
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

  if (!paragraph.hasCode) {
    return (
      <Text {...props} style={[style, typography]}>
        {children}
      </Text>
    );
  }
  return (
    <CodeParagraph
      {...props}
      paragraph={paragraph}
      widths={widths}
      em={em}
      size={size}
      style={[style, typography]}
    >
      {children}
    </CodeParagraph>
  );
}

type RunTextProps = InlineFormat &
  Pick<InlineRun, "text" | "before" | "after"> & {
    size: number;
    variant: MarkdownVariant;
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
}: RunTextProps): ReactElement {
  "use no memo";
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
  const chars = /\P{ASCII}/u.test(text) ? segmentGraphemes(text) : null;
  const first = chars?.[0]?.segment.length ?? 1;
  const last = chars?.at(-1)?.index ?? text.length - 1;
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
    format.code === "linked" && styles.linkCode,
    format.code === "inline" && [styles.code, { fontSize: size, letterSpacing: -size * 0.012 }],
  ];
}

// Nested native Text backgrounds are square. Let the selectable paragraph choose the
// line breaks and use the same fonts in a noninteractive layer behind the code.
function CodeParagraph({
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
  const { appearance } = useMarkdownContext();
  const inset = em * INSET;
  const { fontFamily, fontWeight, fontStyle, fontSize, letterSpacing } =
    NativeStyles.flatten(style) ?? {};
  const font = useMemo(
    () => ({ fontFamily, fontWeight, fontStyle, fontSize, letterSpacing }),
    [fontFamily, fontWeight, fontStyle, fontSize, letterSpacing],
  );
  return (
    <View style={isCode(paragraph.runs[0]) ? { marginLeft: inset } : undefined}>
      <View
        style={NativeStyles.absoluteFill}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {inlineCodeLines(lines, paragraph).map(({ line, parts }) => {
          if (parts.some(({ run }) => run.chip && !widths.has(run.start))) return null;
          const first = parts[0];
          const left = line.x - (first?.first && isCode(first.run) ? inset : 0);
          return (
            <View
              key={line.y}
              style={[
                styles.backgroundLine,
                { left, width: line.width + 2 * inset, top: line.y, height: line.height },
              ]}
            >
              {parts.map(({ run, text, first, last }) =>
                run.chip ? (
                  <View key={run.start} style={{ width: widths.get(run.start) }} />
                ) : (
                  <BackgroundPart
                    key={run.start}
                    {...run.format}
                    text={text}
                    font={font}
                    size={size}
                    variant={appearance.variant}
                    em={em}
                    first={first}
                    last={last}
                    before={run.before}
                    after={run.after}
                  />
                ),
              )}
            </View>
          );
        })}
      </View>
      <Text {...props} style={style} onTextLayout={(e) => setLines(e.nativeEvent.lines)}>
        {children}
      </Text>
    </View>
  );
}

type BackgroundPartProps = Omit<RunTextProps, "openLink" | "spacing"> & {
  font: TextStyle;
  em: number;
  first: boolean;
  last: boolean;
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
  before,
  after,
  ...format
}: BackgroundPartProps): ReactElement {
  "use no memo";
  const inset = em * INSET;
  // The box provides one inset on each side. Include the other half of Android punctuation spacing.
  const extra = (first && before === 2 ? inset : 0) + (last && after === 2 ? inset : 0);
  const label = (
    <Text
      numberOfLines={1}
      style={[
        font,
        runStyle(format, size, variant),
        styles.measure,
        extra ? { marginRight: extra } : null,
      ]}
    >
      {text}
    </Text>
  );
  if (format.code !== "inline") return label;
  return (
    <View
      style={[
        styles.codeBox,
        {
          paddingVertical: em * 0.13,
          paddingLeft: first ? inset : 0,
          paddingRight: last ? inset : 0,
          borderTopLeftRadius: first ? inset : 0,
          borderBottomLeftRadius: first ? inset : 0,
          borderTopRightRadius: last ? inset : 0,
          borderBottomRightRadius: last ? inset : 0,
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
  linkCode: { ...monoWeight("medium"), fontStyle: "normal" },
  backgroundLine: { position: "absolute", flexDirection: "row", alignItems: "center" },
  measure: { opacity: 0 },
  codeBox: { maxHeight: "90%", backgroundColor: theme.desktop.inlineCodeBackground },
  code: { ...monoWeight("medium"), color: theme.desktop.inlineCodeForeground, fontStyle: "normal" },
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
