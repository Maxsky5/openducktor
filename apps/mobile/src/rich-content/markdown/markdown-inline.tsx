import {
  findSessionLinks,
  formatSessionLink,
  parseSessionLink,
  type SessionAddress,
  sessionLinkLabel,
} from "@openducktor/contracts";
import type { PhrasingContent } from "mdast";
import {
  createContext,
  Fragment,
  type ReactElement,
  type ReactNode,
  use,
  useCallback,
  useState,
  useMemo,
} from "react";
import {
  Text,
  Platform,
  type TextStyle,
  View,
  type TextProps,
  type TextLayoutEvent,
  StyleSheet as NativeStyles,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { monoWeight, sansWeight } from "@/theme/tokens";
import { useFontScale } from "@/ui/window-metrics";
import { type MarkdownVariant, useMarkdownContext } from "./markdown-context";
import { inlineCodeRuns, inlineCodeLines } from "./inline-code-layout";
import { plainText } from "./markdown-layout";
import { useSessionLinks } from "../links/session-links";

const CodeSizeContext = createContext<number | null>(null);

// A nonbreaking space in IBM Plex Mono reserves the 0.34em inset. Android substitutes
// a narrower system glyph for the narrow no-break space. Its figure space is one mono cell.
const CODE_PAD = Platform.OS === "android" ? "\u2007" : "\u202f";
const CODE_INSET = 0.34;
const MONO_ADVANCE = 0.6;
// IBM Plex Mono's 1.28em text box plus the 0.13em top and bottom padding on desktop.
const CODE_HEIGHT = 1.28 + 2 * 0.13;

/**
 * Inline Markdown as nested `Text`, styled as the desktop `prose` inline text. Render it inside a
 * `Text` that sets the block font and color; strong and emphasis text keep that color.
 */
function InlineContent({ nodes }: { nodes: readonly PhrasingContent[] }): ReactElement {
  return (
    <>
      {nodes.map((node, index) => (
        // Inline nodes of a parsed block never change order, so the index is a stable key.
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key
        <InlineNode key={index} node={node} />
      ))}
    </>
  );
}

/** Inline nodes that hold other inline nodes. */
type InlineParent = Extract<PhrasingContent, { children: unknown }>;

function InlineNode({ node }: { node: PhrasingContent }): ReactNode {
  const { definitions, appearance } = useMarkdownContext();
  switch (node.type) {
    case "strong":
      return (
        <Text style={styles.strong}>
          <InlineContent nodes={node.children} />
        </Text>
      );
    case "emphasis":
      return (
        <Text style={styles.emphasis}>
          <InlineContent nodes={node.children} />
        </Text>
      );
    case "delete":
      return (
        <Text style={styles.delete}>
          <InlineContent nodes={node.children} />
        </Text>
      );
    case "link": {
      const session = parseSessionLink(node.url);
      if (session) {
        return (
          <InlineSessionChip
            session={session}
            title={sessionLinkLabel(plainText(node), node.url)}
          />
        );
      }
      return (
        <InlineLink url={node.url}>
          <InlineContent nodes={node.children} />
        </InlineLink>
      );
    }
    case "linkReference": {
      const definition = definitions.get(node.identifier);
      const children = <InlineContent nodes={node.children} />;
      return definition === undefined ? (
        children
      ) : (
        <InlineLink url={definition.url}>{children}</InlineLink>
      );
    }
    default:
      return inlineLeaf(node, appearance.variant);
  }
}

/** An inline node without inline children: text, code, math, a break, an image, or a footnote. */
const inlineLeaf = (
  node: Exclude<PhrasingContent, InlineParent>,
  variant: MarkdownVariant,
): ReactNode => {
  switch (node.type) {
    case "text":
      return textWithSessionLinks(node.value);
    case "inlineCode":
      return <InlineCode value={node.value} />;
    case "break":
      return "\n";
    case "image":
    case "imageReference":
      // A paragraph shows its own images as blocks. An image inside a link or emphasis shows its alt text.
      return <Text>{`[${node.alt || "Image"}]`}</Text>;
    case "footnoteReference":
      // The desktop shows a superscript footnote link.
      return (
        <Text style={[styles.link, FOOTNOTE_SIZE[variant]]}>{node.label ?? node.identifier}</Text>
      );
    case "html":
      // Raw HTML shows as its text. It never renders as HTML.
      return node.value;
    case "inlineMath":
      // Math shows in the isolated page. Only a block that is still streaming shows math here.
      return <InlineCode value={node.value} />;
  }
};

/** Text with each bare session link as a session chip, as an agent names a session. */
const textWithSessionLinks = (value: string): ReactNode => {
  const links = findSessionLinks(value);
  if (links.length === 0) return value;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const link of links) {
    if (link.start > cursor) {
      parts.push(<Fragment key={`text-${cursor}`}>{value.slice(cursor, link.start)}</Fragment>);
    }
    parts.push(
      <InlineSessionChip key={`session-${link.start}`} session={link.address} title={link.label} />,
    );
    cursor = link.end;
  }
  if (cursor < value.length) {
    parts.push(<Fragment key={`text-${cursor}`}>{value.slice(cursor)}</Fragment>);
  }
  return parts;
};

/** A session chip inside a line of Markdown text. */
function InlineSessionChip({
  session,
  title,
}: {
  session: SessionAddress;
  title: string | null;
}): ReactElement {
  const sessionLinks = useSessionLinks();
  if (sessionLinks === null) {
    const link = formatSessionLink(session);
    return <InlineLink url={link}>{title ?? link}</InlineLink>;
  }
  return <View style={styles.sessionChip}>{sessionLinks.renderChip(session, title)}</View>;
}

function InlineLink({ url, children }: { url: string; children: ReactNode }): ReactElement {
  const { openLink } = useMarkdownContext();
  const onPress = useCallback(() => openLink(url), [openLink, url]);
  return (
    <Text accessibilityRole="link" onPress={onPress} style={styles.link}>
      <CodeSizeContext value={null}>{children}</CodeSizeContext>
    </Text>
  );
}

function InlineCode({ value }: { value: string }): ReactElement {
  const size = use(CodeSizeContext);
  return size === null ? (
    <Text style={styles.linkCode}>{value}</Text>
  ) : (
    <CodeRun text={value} size={size} first last />
  );
}

type CodeRunProps = { text: string; size: number; first: boolean; last: boolean };

function CodeRun({ text, size, first, last }: CodeRunProps): ReactElement {
  "use no memo";
  const pad = [styles.pad, { fontSize: size * (CODE_INSET / MONO_ADVANCE) }];
  return (
    <>
      {first && <Text style={pad}>{CODE_PAD}</Text>}
      <Text style={[styles.code, { fontSize: size, letterSpacing: -size * 0.012 }]}>{text}</Text>
      {last && <Text style={pad}>{CODE_PAD}</Text>}
    </>
  );
}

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
  const { definitions } = useMarkdownContext();
  const runs = useMemo(() => inlineCodeRuns(nodes, definitions, CODE_PAD), [nodes, definitions]);
  const children = (
    <>
      {open}
      <InlineContent nodes={nodes} />
      {close}
    </>
  );
  if (!runs.some((run) => run.font === "code")) {
    return (
      <Text {...props} style={[style, typography]}>
        {children}
      </Text>
    );
  }
  return (
    <CodeParagraph
      {...props}
      runs={runs}
      size={typography.fontSize * 0.89}
      style={[style, typography]}
    >
      {children}
    </CodeParagraph>
  );
}

/**
 * A nested native Text paints a square background across the entire line. Keep the text in
 * one selectable paragraph and paint the rounded boxes behind it. Invisible text gives each
 * box its native width without taking part in wrapping, selection or accessibility.
 */
function CodeParagraph({
  style,
  runs,
  size,
  children,
  ...props
}: TextProps & { runs: ReturnType<typeof inlineCodeRuns>; size: number }): ReactElement {
  "use no memo";
  const [lines, setLines] = useState<NativeLines>([]);
  const { appearance } = useMarkdownContext();
  const em = size * useFontScale();
  const radius = em * CODE_INSET;
  const maxHeight = em * CODE_HEIGHT;
  const fonts = {
    body: null,
    strong: styles.strong,
    emphasis: styles.emphasis,
    link: styles.link,
    linkCode: styles.linkCode,
    footnote: FOOTNOTE_SIZE[appearance.variant],
  };
  return (
    <View>
      <View
        style={NativeStyles.absoluteFill}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {inlineCodeLines(lines, runs).map(({ line, parts }) => {
          // Android scales line height and type independently at larger text sizes.
          const height = Math.min(maxHeight, line.height * 0.9);
          return (
            <View
              key={line.y}
              style={[
                styles.backgroundLine,
                { left: line.x, top: line.y + (line.height - height) / 2, height },
              ]}
            >
              {parts.map(({ offset, font, ...part }) =>
                font === "code" ? (
                  <View
                    key={offset}
                    style={[
                      styles.codeBox,
                      {
                        borderTopLeftRadius: part.first ? radius : 0,
                        borderBottomLeftRadius: part.first ? radius : 0,
                        borderTopRightRadius: part.last ? radius : 0,
                        borderBottomRightRadius: part.last ? radius : 0,
                      },
                    ]}
                  >
                    <Text style={[style, styles.measure]} numberOfLines={1}>
                      <CodeRun {...part} size={size} />
                    </Text>
                  </View>
                ) : (
                  <Text key={offset} style={[style, fonts[font], styles.measure]} numberOfLines={1}>
                    {part.text}
                  </Text>
                ),
              )}
            </View>
          );
        })}
      </View>
      <Text {...props} style={style} onTextLayout={(event) => setLines(event.nativeEvent.lines)}>
        <CodeSizeContext value={size}>{children}</CodeSizeContext>
      </Text>
    </View>
  );
}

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
  backgroundLine: { position: "absolute", flexDirection: "row" },
  measure: { opacity: 0 },
  pad: { ...monoWeight("medium"), letterSpacing: 0 },
  codeBox: { backgroundColor: theme.desktop.inlineCodeBackground },
  code: { ...monoWeight("medium"), color: theme.desktop.inlineCodeForeground, fontStyle: "normal" },
  // A 20-point compact chip sits on the text line, with space on each side. An inline view
  // stands on the text baseline, so a 14-point placeholder puts the baseline of the 11-point chip
  // label on the baseline of the text. It follows the label growth when the text size changes.
  sessionChip: { marginHorizontal: theme.space.xs, height: 14 + 4 * (rt.fontScale - 1) },
  // The desktop link: `text-foreground underline decoration-muted-foreground`, with the
  // `prose a` weight 500.
  link: {
    ...sansWeight("medium"),
    color: theme.desktop.foreground,
    textDecorationLine: "underline",
    textDecorationColor: theme.desktop.mutedForeground,
  },
}));
