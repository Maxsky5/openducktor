import type { Nodes } from "mdast";
import { type ComponentRef, createContext, use, useSyncExternalStore } from "react";
import type { Text, View } from "react-native";
import type { TaskImageContext } from "../images/image-source";
import type { CitationMarkStart, CitationRange } from "./citation-text";
import type { MarkdownDefinitions } from "./markdown-document";

/**
 * The desktop Markdown variants. `document` is the chat answer and document text: 15-point text
 * with desktop heading sizes. `compact` is the desktop `prose-sm` text of reasoning, system
 * prompts, and previews: 13-point text with small headings and tight margins.
 */
export type MarkdownVariant = "document" | "compact";

/**
 * The desktop `markdown-renderer-components.tsx` classes. `document` is `prose text-sm
 * leading-relaxed` and `compact` is `prose-sm text-[13px] leading-relaxed`, each one step larger
 * on the phone: 15/24 and 14/22. Headings keep the `prose` em sizes of the document variant, and
 * `prose-headings:text-sm` in the compact variant.
 */
export const MARKDOWN_BODY = {
  document: { fontSize: 15, lineHeight: 24 },
  compact: { fontSize: 14, lineHeight: 22 },
} as const;

/**
 * How a Markdown text looks. `muted` draws all text in the muted foreground, as the desktop
 * reasoning and task previews. `italic` slants prose but not code, as the desktop reasoning.
 * `highlightCode` colors fenced code with the desktop One Light and One Dark themes; the desktop
 * chat shows plain code, and the desktop documents highlight it.
 */
export type MarkdownAppearance = {
  readonly variant: MarkdownVariant;
  readonly muted: boolean;
  readonly italic: boolean;
  readonly highlightCode: boolean;
};

export const DEFAULT_MARKDOWN_APPEARANCE: MarkdownAppearance = {
  variant: "document",
  muted: false,
  italic: false,
  highlightCode: true,
};

/**
 * Whether the list row of a Markdown text is in view. A list that tracks its rows passes it, so
 * only images and isolated pages render again when the row scrolls in or out.
 */
export type MarkdownVisibility = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly isVisible: () => boolean;
};

/** What the parts of one Markdown block need from their view. */
export type MarkdownRenderContext = {
  readonly appearance: MarkdownAppearance;
  readonly definitions: MarkdownDefinitions;
  readonly openLink: (href: string) => void;
  readonly imageContext: TaskImageContext | null;
  /** Task images that an editor staged and the host has not saved yet: asset ID to device file. */
  readonly stagedImages: ReadonlyMap<string, string> | null;
  readonly selectable: boolean;
  readonly streaming: boolean;
  /** The visibility of the list row, or null for a text that is always in view. */
  readonly visibility: MarkdownVisibility | null;
};

export const MarkdownContext = createContext<MarkdownRenderContext | null>(null);

export const useMarkdownContext = (): MarkdownRenderContext => {
  const context = use(MarkdownContext);
  if (context === null) throw new Error("Markdown parts render only inside MarkdownBlockView.");
  return context;
};

const subscribeToNothing = (): (() => void) => () => {};
const alwaysVisible = (): boolean => true;

/** False while the list row of the block is out of view, so images and pages wait. */
export const useMarkdownVisible = (): boolean => {
  const { visibility } = useMarkdownContext();
  const read = visibility?.isVisible ?? alwaysVisible;
  return useSyncExternalStore(visibility?.subscribe ?? subscribeToNothing, read, read);
};

/**
 * The marked part of the value of each node of a cited passage, in the block that holds the
 * passage. It is null in every other block, so a mark renders only the blocks that it changes.
 */
export const MarkdownHighlightContext = createContext<ReadonlyMap<Nodes, CitationRange> | null>(
  null,
);

/**
 * Where a cited passage starts on screen: a view, and the top and height of the line in it. A null
 * height means the whole view, such as a code block.
 */
export type MarkdownMarkLayout = {
  view: ComponentRef<typeof View> | ComponentRef<typeof Text>;
  top: number;
  height: number | null;
};

/**
 * Takes the place of a cited passage after its mark renders, so the list can bring the passage
 * into view. A null place means that the view could not find the passage in what it draws. The
 * context is null where nothing scrolls to a mark, such as a list that is not on screen.
 */
export const MarkdownMarkRevealContext = createContext<
  ((mark: MarkdownMarkLayout | null) => void) | null
>(null);

/**
 * The start of the cited passage, in the block that holds it, when a paragraph or a heading shows
 * it. That text view reports the line of the start. Null in every other block.
 */
export const MarkdownMarkStartContext = createContext<CitationMarkStart | null>(null);
