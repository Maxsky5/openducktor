import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  useOnSessionViewHide,
  useOnSessionViewShow,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  type ChatCitationSelector,
  type ChatCitationSource,
  citationSourceLabel,
  createCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import {
  type CitedPassage,
  citeMarkdownPassage,
  citePlainTextPassage,
} from "@openducktor/frontend-core/citations/markdown-citations";
import { MessageSquarePlus } from "lucide-react";
import { memo, type ReactElement, type RefObject, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  CITATION_SOURCE_ATTRIBUTE,
  closestCitationRoot,
  readCitationText,
  readRangeOffsets,
} from "./citation-dom";
import { NewCommentCard } from "@/features/feedback/comment-card";
import { showDraftPassage } from "./citation-highlights";
import type { CitationSourceContent, CitationSourceRegistry } from "./citation-source-registry";

/** The Markdown of the passage that `selector` finds in a source, and its selector. */
const citeSourcePassage = (
  content: CitationSourceContent,
  selector: ChatCitationSelector,
): CitedPassage | null =>
  content.format === "markdown"
    ? citeMarkdownPassage(content.value, selector)
    : citePlainTextPassage(content.value, selector);

/** Where the button shows: its edge next to the selection, and its center. */
type ButtonPlace = { top: number; left: number; above: boolean };

type SelectionTarget = { root: HTMLElement; range: Range; place: ButtonPlace };

const BUTTON_GAP_PX = 6;
/** The height of the button and its gap, which must fit above the selection in the container. */
const BUTTON_ROOM_PX = 32;

/**
 * The button shows above the first line of the selection, so it does not hide the text that the
 * user reads next. Without room in the container above that line, it shows below the last line.
 */
const placeButton = (range: Range, container: HTMLElement): ButtonPlace => {
  const lines = [...range.getClientRects()].filter((rect) => rect.width > 0);
  const first = lines[0] ?? range.getBoundingClientRect();
  const last = lines.at(-1) ?? first;
  if (first.top - BUTTON_ROOM_PX >= container.getBoundingClientRect().top) {
    return { top: first.top - BUTTON_GAP_PX, left: first.left + first.width / 2, above: true };
  }
  return { top: last.bottom + BUTTON_GAP_PX, left: last.left + last.width / 2, above: false };
};

/**
 * The selection of one citable source inside the container: both ends in one root, with text
 * other than whitespace. Null for any other selection.
 */
const readSelectionTarget = (container: HTMLElement | null): SelectionTarget | null => {
  const selection = container?.ownerDocument.getSelection();
  if (!container || !selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const root = closestCitationRoot(range.startContainer);
  if (
    !root ||
    root.dataset.citable !== "true" ||
    root !== closestCitationRoot(range.endContainer) ||
    !container.contains(root) ||
    range.toString().trim().length === 0
  ) {
    return null;
  }
  return { root, range, place: placeButton(range, container) };
};

/** The comment box shows under the selection, or above it without room below. */
const COMMENT_BOX_HEIGHT_PX = 176;
const COMMENT_BOX_WIDTH_PX = 320;

/** The comment box opens at the end of the selection, inside the window. */
type BoxPlace = { top: number; left: number };

/** The box reads its place once when it opens, not on each key that the user types. */
type CommentDraft = { root: HTMLElement; range: Range; target: string; box: BoxPlace };

/** The box starts at the left edge of the passage, as a popover of the passage. */
const placeCommentBox = (range: Range): BoxPlace => {
  const lines = [...range.getClientRects()].filter((rect) => rect.width > 0);
  const first = lines[0] ?? range.getBoundingClientRect();
  const last = lines.at(-1) ?? first;
  const below = last.bottom + BUTTON_GAP_PX;
  const top =
    below + COMMENT_BOX_HEIGHT_PX <= window.innerHeight
      ? below
      : Math.max(8, first.top - BUTTON_GAP_PX - COMMENT_BOX_HEIGHT_PX);
  const passageLeft = Math.min(...lines.map((line) => line.left), first.left);
  const left = Math.min(Math.max(8, passageLeft), window.innerWidth - COMMENT_BOX_WIDTH_PX - 8);
  return { top, left };
};

/**
 * A floating Comment button near a valid selection in a transcript or an artifact. Comment opens
 * a box at the passage, where the user writes a comment for the agent. Saving adds the passage
 * and the comment to the pending citations of the chat. A selection alone changes nothing.
 */
export const CitationSelectionButton = memo(function CitationSelectionButton({
  ownerKey,
  registry,
  containerRef,
  sourceOf,
}: {
  /** The chat whose composer takes the new citations. */
  ownerKey: string;
  registry: CitationSourceRegistry;
  containerRef: RefObject<HTMLElement | null>;
  /** The citation source of a source root, by its source key, or null when it is gone. */
  sourceOf: (key: string) => ChatCitationSource | null;
}): ReactElement | null {
  const { drafts, feedback } = useClientConnection();
  const [target, setTarget] = useState<SelectionTarget | null>(null);
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const [draftHidden, setDraftHidden] = useState(false);
  const [comment, setComment] = useState("");

  useOnSessionViewHide(
    () => {
      setTarget(null);
      if (draft !== null) setDraftHidden(true);
    },
    { onUnmount: false },
  );
  useOnSessionViewShow(() => {
    setDraftHidden(false);
  });

  useEffect(() => {
    const container = containerRef.current;
    // A drag or a scroll sends many events in a frame, so the button reads the selection once
    // per frame, before the frame paints.
    let frame: number | null = null;
    const update = (): void => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        setTarget(readSelectionTarget(containerRef.current));
      });
    };
    document.addEventListener("selectionchange", update);
    container?.addEventListener("scroll", update, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", update);
      container?.removeEventListener("scroll", update);
      if (frame !== null) cancelAnimationFrame(frame);
      setTarget(null);
    };
  }, [containerRef]);

  // The passage keeps a mark while its comment box is open, since the field takes the selection.
  useEffect(
    () => (draft === null || draftHidden ? undefined : showDraftPassage(draft.range)),
    [draft, draftHidden],
  );

  const close = (): void => {
    setDraft(null);
    setComment("");
    setDraftHidden(false);
  };

  const save = (open: CommentDraft): void => {
    const key = open.root.getAttribute(CITATION_SOURCE_ATTRIBUTE) ?? "";
    const source = sourceOf(key);
    const content = registry.readRoot(key)?.readContent() ?? null;
    const text = readCitationText(open.root);
    const { start, end } = readRangeOffsets(text, open.range);
    const selector = createCitationSelector(text.text, start, end);
    const passage = content && selector ? citeSourcePassage(content, selector) : null;
    if (!source || !passage) {
      feedback.show("error", "Could not add the comment", {
        description: "The text changed. Select the passage again.",
      });
      return;
    }
    drafts.citations
      .getState()
      .addCitation(ownerKey, { source, ...passage, comment: comment.trim() });
    close();
  };

  if (draft !== null && !draftHidden) {
    const { box } = draft;
    return createPortal(
      <section
        aria-label="New comment"
        className="fixed z-50 rounded-lg shadow-lg"
        style={{ top: box.top, left: box.left, width: COMMENT_BOX_WIDTH_PX }}
        data-page-occluder=""
        data-testid="chat-citation-comment-box"
      >
        <NewCommentCard
          kind="passage"
          target={`Comment on ${draft.target}`}
          placeholder="What should the agent know about this passage?"
          editing={{
            text: comment,
            onChange: setComment,
            onCancel: close,
            onSave: () => save(draft),
          }}
          surface="card"
        />
      </section>,
      document.body,
    );
  }

  if (draft !== null || target === null) return null;

  return createPortal(
    <Button
      type="button"
      size="xs"
      variant="outline"
      // The button floats over the text, so it takes the opaque surface of a floating layer.
      className={cn(
        "fixed z-50 -translate-x-1/2 border-overlay-border bg-popover shadow-md hover:bg-accent",
        target.place.above && "-translate-y-full",
      )}
      style={{ top: target.place.top, left: target.place.left }}
      // The button keeps the selection when the user presses it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const source = sourceOf(target.root.getAttribute(CITATION_SOURCE_ATTRIBUTE) ?? "");
        const range = target.range.cloneRange();
        setDraft({
          root: target.root,
          range,
          target: source ? citationSourceLabel(source) : "this passage",
          box: placeCommentBox(range),
        });
        setDraftHidden(false);
        target.root.ownerDocument.getSelection()?.removeAllRanges();
      }}
      data-testid="chat-citation-cite-button"
      data-page-occluder=""
    >
      <MessageSquarePlus aria-hidden="true" />
      Comment
    </Button>,
    document.body,
  );
});
