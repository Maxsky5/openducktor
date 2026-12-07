/**
 * Markdown views in the desktop `.markdown-body prose` style. `MarkdownView` renders a whole
 * text, and `MarkdownBlocks` renders a parsed text, both with the desktop space between blocks.
 * A long text can render its top-level blocks as list rows instead; the rows then set their own
 * space:
 *
 *   const document = useMarkdownBlocks(markdown, revision);
 *   <FlashList
 *     data={document.blocks}
 *     keyExtractor={(block) => block.key}
 *     renderItem={({ item }) => <MarkdownBlockView block={item} definitions={document.definitions} />}
 *   />
 *
 * Native views draw blocks without math or Mermaid. Math and Mermaid blocks render in the
 * isolated page view, which mounts only while `visibility` reports the row in view.
 */
import {
  type ComponentRef,
  memo,
  type ReactElement,
  type RefObject,
  use,
  useEffect,
  useId,
  useMemo,
  useRef,
} from "react";
import { View, type ViewStyle } from "react-native";
import type { TaskImageContext } from "../images/image-source";
import { type FileLinkHandler, useLinkOpener } from "../links/use-link-opener";
import {
  type BlockCitationMarks,
  blockCitationMarks,
  type CitationRange,
  documentCitationMarks,
} from "./citation-text";
import { IsolatedBlockView } from "./isolated-block-view";
import {
  DEFAULT_MARKDOWN_APPEARANCE,
  type MarkdownAppearance,
  MarkdownContext,
  MarkdownHighlightContext,
  MarkdownMarkRevealContext,
  MarkdownMarkStartContext,
  type MarkdownRenderContext,
  type MarkdownVariant,
  type MarkdownVisibility,
} from "./markdown-context";
import {
  type MarkdownBlock,
  type MarkdownDefinitions,
  type MarkdownDocument,
  readMarkdownDocument,
} from "./markdown-document";
import { MarkedBlock, NativeBlock } from "./markdown-native-block";
import { markdownBlockGap } from "./markdown-spacing";

export type { MarkdownBlock, MarkdownDefinitions, MarkdownDocument } from "./markdown-document";
export type { FileLinkHandler } from "../links/use-link-opener";
export type { TaskImageContext } from "../images/image-source";

/**
 * The top-level blocks of `markdown`. The revision or view ID keys the parse cache. While text
 * streams, only the end of the text parses again.
 */
export const useMarkdownBlocks = (
  markdown: string,
  revision?: string | number,
): MarkdownDocument => {
  const viewId = useId();
  const source = revision ?? viewId;
  return useMemo(() => readMarkdownDocument(markdown, source), [markdown, source]);
};

/** The look of a Markdown text. Every prop is optional and has the desktop document default. */
export type MarkdownAppearanceProps = {
  /** `document` (default) or the smaller `compact` desktop variant. */
  variant?: MarkdownVariant | undefined;
  /** Draws all text in the muted foreground, as the desktop reasoning and previews. */
  muted?: boolean | undefined;
  /** Slants the prose but not the code, as the desktop reasoning. */
  italic?: boolean | undefined;
  /** Colors fenced code. The desktop chat shows plain code. Defaults to true. */
  highlightCode?: boolean | undefined;
};

const useAppearance = ({
  variant = DEFAULT_MARKDOWN_APPEARANCE.variant,
  muted = DEFAULT_MARKDOWN_APPEARANCE.muted,
  italic = DEFAULT_MARKDOWN_APPEARANCE.italic,
  highlightCode = DEFAULT_MARKDOWN_APPEARANCE.highlightCode,
}: MarkdownAppearanceProps): MarkdownAppearance =>
  useMemo(
    () => ({ variant, muted, italic, highlightCode }),
    [highlightCode, italic, muted, variant],
  );

export type MarkdownBlockViewProps = MarkdownAppearanceProps & {
  block: MarkdownBlock;
  definitions: MarkdownDefinitions;
  onFileLinkPress?: FileLinkHandler | undefined;
  /** The task of `odt-asset:` images. Without it, task images show a notice. */
  imageContext?: TaskImageContext | null | undefined;
  /** Staged task images that are not saved on the host yet: asset ID to device file URI. */
  stagedImages?: ReadonlyMap<string, string> | null | undefined;
  selectable?: boolean | undefined;
  streaming?: boolean | undefined;
  /**
   * The visibility of the list row. Images and isolated pages wait while the row is out of view.
   * Only they read it, so the text does not render again when the row scrolls in or out.
   */
  visibility?: MarkdownVisibility | null | undefined;
  /**
   * The marks of a cited passage in this block, from `blockCitationMarks`, or null for a block
   * without a part of the passage.
   */
  marks?: BlockCitationMarks | null | undefined;
};

const sameImageContext = (left: TaskImageContext | null, right: TaskImageContext | null): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.workspaceId === right.workspaceId &&
    left.taskId === right.taskId &&
    left.issue?.repoPath === right.issue?.repoPath &&
    left.issue?.providerId === right.issue?.providerId);

/** One top-level block. Use it as a list row. */
export const MarkdownBlockView = memo(
  function MarkdownBlockView({
    block,
    definitions,
    onFileLinkPress,
    imageContext = null,
    stagedImages = null,
    selectable = false,
    streaming = false,
    visibility = null,
    marks = null,
    ...appearanceProps
  }: MarkdownBlockViewProps): ReactElement {
    const openLink = useLinkOpener(onFileLinkPress);
    const appearance = useAppearance(appearanceProps);
    const context = useMemo<MarkdownRenderContext>(
      () => ({
        appearance,
        definitions,
        openLink,
        imageContext,
        stagedImages,
        selectable,
        streaming,
        visibility,
      }),
      [
        appearance,
        definitions,
        imageContext,
        openLink,
        selectable,
        stagedImages,
        streaming,
        visibility,
      ],
    );
    const pageMark = marks?.pageMark ?? null;
    let content: ReactElement;
    if (block.route === "native") {
      content = <NativeBlock node={block.node} streaming={block.streaming} />;
    } else {
      // A passage of math alone shows the mark on the whole block. The page marks a passage in
      // the text of its math. A diagram has no citation text, so it gets no mark.
      content = (
        <MarkedBlock marked={pageMark === null && (marks?.highlights.size ?? 0) > 0}>
          <IsolatedBlockView
            source={block.source}
            node={block.node}
            route={block.route}
            definitions={definitions}
            appearance={appearance}
            onLinkPress={openLink}
            mark={pageMark}
          />
        </MarkedBlock>
      );
    }
    return (
      <MarkdownContext value={context}>
        <MarkdownHighlightContext value={marks?.highlights ?? null}>
          <MarkdownMarkStartContext value={marks?.markStart ?? null}>
            {content}
          </MarkdownMarkStartContext>
        </MarkdownHighlightContext>
      </MarkdownContext>
    );
  },
  (previous, next) =>
    previous.block === next.block &&
    previous.definitions === next.definitions &&
    previous.onFileLinkPress === next.onFileLinkPress &&
    previous.selectable === next.selectable &&
    previous.streaming === next.streaming &&
    previous.visibility === next.visibility &&
    previous.marks === next.marks &&
    previous.stagedImages === next.stagedImages &&
    previous.variant === next.variant &&
    previous.muted === next.muted &&
    previous.italic === next.italic &&
    previous.highlightCode === next.highlightCode &&
    sameImageContext(previous.imageContext ?? null, next.imageContext ?? null),
);

/**
 * The ref for the view of one block. A passage that starts in a paragraph or a heading reports its
 * line from that text view, and one that starts in a math page reports its line from the page. In
 * any other block, such as code, this view reports itself, so the list brings the whole block into
 * view.
 */
export const useBlockMarkReveal = (
  marks: BlockCitationMarks | null,
): RefObject<ComponentRef<typeof View> | null> => {
  const revealMark = use(MarkdownMarkRevealContext);
  const ref = useRef<ComponentRef<typeof View>>(null);
  // Each opened citation gives new marks, so the block reports again.
  useEffect(() => {
    const view = ref.current;
    if (marks?.revealsBlock && view !== null) revealMark?.({ view, top: 0, height: null });
  }, [marks, revealMark]);
  return ref;
};

export type MarkdownBlocksProps = MarkdownAppearanceProps & {
  document: MarkdownDocument;
  onFileLinkPress?: FileLinkHandler | undefined;
  imageContext?: TaskImageContext | null | undefined;
  stagedImages?: ReadonlyMap<string, string> | null | undefined;
  selectable?: boolean | undefined;
  streaming?: boolean | undefined;
  visibility?: MarkdownVisibility | null | undefined;
  /**
   * The range of a cited passage to mark, in the citation text of `document` (see
   * `documentCitationText`), or null for no mark.
   */
  highlight?: CitationRange | null | undefined;
};

const gapStyles = new Map<number, ViewStyle>();
/** One style for each block gap, so a streamed text that renders again sends no new styles. */
const gapStyleOf = (gap: number): ViewStyle => {
  let style = gapStyles.get(gap);
  if (!style) {
    style = { marginTop: gap };
    gapStyles.set(gap, style);
  }
  return style;
};

/**
 * All blocks of a parsed text, with the desktop space between blocks: the larger of the bottom
 * margin of a block and the top margin of the next one, as CSS margins collapse.
 */
export const MarkdownBlocks = memo(function MarkdownBlocks({
  document,
  variant = DEFAULT_MARKDOWN_APPEARANCE.variant,
  streaming = false,
  highlight = null,
  ...props
}: MarkdownBlocksProps): ReactElement {
  const marks = useMemo(
    () => (highlight === null ? null : documentCitationMarks(document, highlight)),
    [document, highlight],
  );
  const start = marks?.start ?? null;
  const startBlockRef = useBlockMarkReveal(
    start === null ? null : blockCitationMarks(marks, start.blockIndex),
  );
  return (
    <View>
      {document.blocks.map((block, index) => (
        <View
          key={block.key}
          ref={index === start?.blockIndex ? startBlockRef : undefined}
          style={gapStyleOf(markdownBlockGap(document.blocks[index - 1], block, variant))}
        >
          <MarkdownBlockView
            block={block}
            definitions={document.definitions}
            variant={variant}
            streaming={streaming && block.streaming}
            // Only the blocks of the passage get marks, so the other blocks do not render.
            marks={blockCitationMarks(marks, index)}
            {...props}
          />
        </View>
      ))}
    </View>
  );
});

export type MarkdownViewProps = MarkdownAppearanceProps & {
  markdown: string;
  /** A message ID, or a message ID with its text revision. It keys the parse cache. */
  revision?: string | number | undefined;
  onFileLinkPress?: FileLinkHandler | undefined;
  imageContext?: TaskImageContext | null | undefined;
  stagedImages?: ReadonlyMap<string, string> | null | undefined;
  selectable?: boolean | undefined;
};

/** A whole Markdown text. For a long text, render `MarkdownBlockView` rows in a list. */
export const MarkdownView = memo(function MarkdownView({
  markdown,
  revision,
  ...props
}: MarkdownViewProps): ReactElement {
  const document = useMarkdownBlocks(markdown, revision);
  return <MarkdownBlocks document={document} {...props} />;
});
