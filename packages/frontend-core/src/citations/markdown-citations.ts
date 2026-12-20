/**
 * The citation text of Markdown, read from its mdast tree, and the Markdown of a cited passage.
 * The citation text is the text that a reader sees: code language labels and list markers are
 * out, math counts as its TeX source, and an image or a Mermaid diagram adds no text. Raw HTML
 * adds no text, because desktop does not show it: an HTML tag gives only the text around it, and
 * an HTML block shows nothing. Desktop reads the same text from its rendered DOM.
 */
import type { Definition, Nodes, Root, RootContent } from "mdast";
import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown, gfmToMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown, mathToMarkdown } from "mdast-util-math";
import { type Options as ToMarkdownOptions, toMarkdown } from "mdast-util-to-markdown";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import {
  type ChatCitationSelector,
  createCitationSelector,
  resolveCitationSelector,
} from "./chat-citations";

/** The Markdown syntax of the app renderers: GitHub Flavored Markdown and math. */
const CITATION_MARKDOWN_PARSE_OPTIONS: Options = {
  extensions: [gfm(), math()],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
};

/** A node that shows its `value` as text, and the place of that value in the citation text. */
type CitationLeaf = { readonly node: Nodes; readonly start: number; readonly end: number };

type BlockCitationText = { readonly text: string; readonly leaves: readonly CitationLeaf[] };

/** The break between two top-level blocks. */
const CITATION_BLOCK_BREAK = "\n\n";
const FLOW_BREAK = "\n";
const ROW_BREAK = "\n";
const CELL_BREAK = "\t";

/** Nodes that show their value as it is. */
const VALUE_TYPES: ReadonlySet<string> = new Set([
  "text",
  "inlineCode",
  "inlineMath",
  "code",
  "math",
]);

/** The citation text of one top-level block, and the place of each text node in it. */
const readBlockCitationText = (block: RootContent, cellBreak = CELL_BREAK): BlockCitationText => {
  let text = "";
  const leaves: CitationLeaf[] = [];
  const visitAll = (nodes: readonly Nodes[], separator: string): void => {
    for (const [index, child] of nodes.entries()) {
      if (index > 0) text += separator;
      visit(child);
    }
  };
  const visit = (node: Nodes): void => {
    // The renderers draw a Mermaid fence as a picture, as an image.
    if (node.type === "code" && node.lang === "mermaid") return;
    if (VALUE_TYPES.has(node.type) && "value" in node) {
      leaves.push({ node, start: text.length, end: text.length + node.value.length });
      text += node.value;
      return;
    }
    switch (node.type) {
      case "break":
        text += "\n";
        return;
      case "blockquote":
      case "list":
      case "listItem":
      case "footnoteDefinition":
        visitAll(node.children, FLOW_BREAK);
        return;
      case "table":
        visitAll(node.children, ROW_BREAK);
        return;
      case "tableRow":
        visitAll(node.children, cellBreak);
        return;
      default:
        // Images, footnote references, rules, definitions, and HTML show no text of their own.
        if ("children" in node) visitAll(node.children, "");
    }
  };
  visit(block);
  return { text, leaves };
};

type ReadMarkdown = {
  readonly root: Root;
  readonly text: string;
  /** The place of each text node in `text`. */
  readonly places: ReadonlyMap<Nodes, { start: number; end: number }>;
};

/** The citation text of Markdown. A block without text adds no break. */
const readMarkdown = (markdown: string, cellBreak?: string): ReadMarkdown => {
  const root = fromMarkdown(markdown, CITATION_MARKDOWN_PARSE_OPTIONS);
  let text = "";
  const places = new Map<Nodes, { start: number; end: number }>();
  for (const block of root.children) {
    const blockText = readBlockCitationText(block, cellBreak);
    if (blockText.text.length > 0 && text.length > 0) text += CITATION_BLOCK_BREAK;
    for (const leaf of blockText.leaves) {
      places.set(leaf.node, { start: text.length + leaf.start, end: text.length + leaf.end });
    }
    text += blockText.text;
  }
  return { root, text, places };
};

/** The citation text of Markdown. */
export const markdownCitationText = (markdown: string): string => readMarkdown(markdown).text;

/** A plain text preview needs visible column boundaries even when the font collapses tabs. */
export const markdownPreviewText = (markdown: string): string => readMarkdown(markdown, " | ").text;

const TO_MARKDOWN_OPTIONS: ToMarkdownOptions = {
  bullet: "-",
  rule: "-",
  extensions: [gfmToMarkdown(), mathToMarkdown()],
};

/** The passage that Cite keeps: its Markdown, and its selector in the citation text. */
export type CitedPassage = { readonly markdown: string; readonly selector: ChatCitationSelector };

type Cut = { start: number; end: number };

/**
 * A cut copy of a node as an mdast node. SAFETY: a copy keeps the type of its node, and a parent
 * gets only cuts of its own children, which keep their types, so the copy is a valid node.
 */
const asCutNode = <Copy extends { readonly type: Nodes["type"] }>(node: Copy): Nodes =>
  // SAFETY: See the note on this function.
  node as Nodes;

/**
 * A cut top-level block. SAFETY: a cut keeps the type of the block that it copies, and the content
 * of a top-level footnote is flow content.
 */
const asCutBlock = (node: Nodes): RootContent =>
  // SAFETY: See the note on this function.
  node as RootContent;

/**
 * Keeps the text nodes inside the range, and the structure around them. A code or math block
 * keeps whole lines, and an inline code span or formula stays whole, so `cut` grows to the text
 * that the excerpt keeps.
 */
const cutTree = (
  read: ReadMarkdown,
  range: { start: number; end: number },
  definitions: ReadonlyMap<string, Definition>,
): { blocks: RootContent[]; cut: Cut } | null => {
  const cut: Cut = { start: Number.POSITIVE_INFINITY, end: Number.NEGATIVE_INFINITY };
  const keep = (start: number, end: number): void => {
    cut.start = Math.min(cut.start, start);
    cut.end = Math.max(cut.end, end);
  };

  const cutLeaf = (node: Nodes & { value: string }): Nodes | null => {
    const place = read.places.get(node);
    if (place === undefined || place.end <= range.start || place.start >= range.end) return null;
    let from = Math.max(range.start, place.start) - place.start;
    let to = Math.min(range.end, place.end) - place.start;
    if (node.type === "inlineCode" || node.type === "inlineMath") {
      from = 0;
      to = node.value.length;
    } else if (node.type === "code" || node.type === "math") {
      from = node.value.lastIndexOf("\n", from - 1) + 1;
      const lineEnd = node.value.indexOf("\n", to);
      to = lineEnd < 0 ? node.value.length : lineEnd;
    }
    keep(place.start + from, place.start + to);
    return asCutNode({ ...node, value: node.value.slice(from, to) });
  };

  const cutChildren = (children: readonly Nodes[]): Nodes[] =>
    children.flatMap((child) => {
      // The excerpt drops footnote references, and a renderer does not show a footnote without a
      // reference. Thus a footnote gives its content.
      if (child.type === "footnoteDefinition") return cutChildren(child.children);
      const kept = cutNode(child);
      return kept === null ? [] : [kept];
    });

  const cutNode = (node: Nodes): Nodes | null => {
    if (VALUE_TYPES.has(node.type) && "value" in node) return cutLeaf(node);
    switch (node.type) {
      // A line break stays. `trimBreaks` removes the breaks at the edges of the cut.
      case "break":
        return node;
      case "linkReference": {
        // The excerpt has no definitions, so a reference link becomes a plain link.
        const children = cutChildren(node.children);
        if (children.length === 0) return null;
        const definition = definitions.get(node.identifier.toLowerCase());
        return definition
          ? asCutNode({ type: "link", url: definition.url, title: definition.title, children })
          : asCutNode({ ...node, children });
      }
      case "tableRow": {
        // A row keeps every cell, so the columns stay in place; cells outside the range are empty.
        let kept = false;
        const children = node.children.map((cell) => {
          const keptCell = cutNode(cell);
          if (keptCell !== null) kept = true;
          return keptCell ?? { ...cell, children: [] };
        });
        return kept ? asCutNode({ ...node, children }) : null;
      }
      case "list": {
        const items = node.children.map((item) => cutNode(item));
        const first = items.findIndex((item) => item !== null);
        if (first < 0) return null;
        const children = items.filter((item) => item !== null);
        const start = node.ordered ? (node.start ?? 1) + first : node.start;
        return asCutNode({ ...node, start, children });
      }
      default: {
        if (!("children" in node)) return null;
        const children = trimBreaks(cutChildren(node.children));
        return children.length > 0 ? asCutNode({ ...node, children }) : null;
      }
    }
  };

  const kept = read.root.children.map((block) => cutChildren([block]).map(asCutBlock));
  const first = kept.findIndex((blocks) => blocks.length > 0);
  if (first < 0) return null;
  const last = kept.findLastIndex((blocks) => blocks.length > 0);
  // A block without text between two kept blocks, such as a rule, stays. An HTML block shows
  // nothing on desktop, so the excerpt does not keep it.
  const blocks = read.root.children.slice(first, last + 1).flatMap((block, index) => {
    const keptBlocks = kept[first + index]!;
    if (keptBlocks.length > 0) return keptBlocks;
    return readBlockCitationText(block).text.length === 0 &&
      block.type !== "definition" &&
      block.type !== "html"
      ? [block]
      : [];
  });
  trimEdges(blocks);
  return { blocks, cut };
};

/** Line breaks at the edges of a cut paragraph show nothing. */
const trimBreaks = (children: Nodes[]): Nodes[] => {
  let start = 0;
  let end = children.length;
  while (start < end && children[start]!.type === "break") start += 1;
  while (end > start && children[end - 1]!.type === "break") end -= 1;
  return children.slice(start, end);
};

/** The excerpt loses the outer whitespace of its first and last text. */
const trimEdges = (blocks: RootContent[]): void => {
  const leaves: Nodes[] = [];
  const collect = (node: Nodes): void => {
    if (VALUE_TYPES.has(node.type)) leaves.push(node);
    else if ("children" in node) for (const child of node.children) collect(child);
  };
  for (const block of blocks) collect(block);
  const first = leaves[0];
  if (first?.type === "text") first.value = first.value.trimStart();
  const last = leaves.at(-1);
  if (last?.type === "text") last.value = last.value.trimEnd();
};

const readDefinitions = (root: Root): Map<string, Definition> => {
  const definitions = new Map<string, Definition>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition") definitions.set(node.identifier.toLowerCase(), node);
    else if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(root);
  return definitions;
};

/**
 * The Markdown of the passage that `selector` finds in `markdown`, with its selector in the
 * citation text. Null when the passage is not in the Markdown.
 */
export const citeMarkdownPassage = (
  markdown: string,
  selector: ChatCitationSelector,
): CitedPassage | null => {
  const read = readMarkdown(markdown);
  const range = resolveCitationSelector(read.text, selector);
  if (range === null) return null;
  const result = cutTree(read, range, readDefinitions(read.root));
  if (result === null) return null;
  const excerpt = toMarkdown({ type: "root", children: result.blocks }, TO_MARKDOWN_OPTIONS);
  const cutSelector = createCitationSelector(read.text, result.cut.start, result.cut.end);
  if (cutSelector === null) return null;
  return { markdown: excerpt.trimEnd(), selector: cutSelector };
};

/** A plain-text passage keeps its lines in a text code fence. */
export const citePlainTextPassage = (
  text: string,
  selector: ChatCitationSelector,
): CitedPassage | null => {
  const range = resolveCitationSelector(text, selector);
  if (range === null) return null;
  const passage = text.slice(range.start, range.end);
  const longestFence = Math.max(2, ...(passage.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestFence + 1);
  return { markdown: `${fence}text\n${passage}\n${fence}`, selector };
};
