import { readOwnerCitations } from "@openducktor/frontend-core/citations/chat-citation-store";
import { useChatCitationStore } from "@openducktor/frontend-core/citations/use-chat-citations";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { InlineCommentDraft } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { useInlineCommentDraftStore } from "@openducktor/frontend-core/drafts/use-inline-comment-draft-store";
import { memo, type ReactElement, use, useState } from "react";
import { useStore } from "zustand";
import {
  type BrowserAnnotation,
  useBrowserAnnotationStore,
} from "@/features/browser-annotations/browser-annotation-store";
import { ChatCitationNavigatorContext } from "@/features/chat-citations/chat-citation-navigator";
import { pendingDiffItem } from "./diff-feedback";
import { FeedbackItemChip } from "./feedback-item";
import { pendingPageItem } from "./page-feedback";
import { pendingPassageItem } from "./passage-feedback";

/** The row shows this many chips, and folds the others into a `+N` chip. */
const SHOWN_CHIPS = 4;

const NO_DRAFTS: InlineCommentDraft[] = [];
const NO_ANNOTATIONS: BrowserAnnotation[] = [];

/**
 * The feedback that the next message carries, as one row of chips at the top of the composer card:
 * comments on passages of the chat and of artifacts, diff comments, and browser annotations. A
 * chip opens the details of its item, where the user edits or removes it.
 */
export const PendingFeedbackRow = memo(function PendingFeedbackRow(
  props: PendingFeedbackOwners,
): ReactElement | null {
  // A composer without owners takes no feedback, and may have no host connection.
  return props.citationOwnerKey === null && props.commentOwnerKey === null ? null : (
    <PendingFeedbackChips {...props} />
  );
});

type PendingFeedbackOwners = {
  citationOwnerKey: string | null;
  /** The owner of the diff comments and the browser annotations. */
  commentOwnerKey: string | null;
};

function PendingFeedbackChips({
  citationOwnerKey,
  commentOwnerKey,
}: PendingFeedbackOwners): ReactElement | null {
  const citations = useChatCitationStore((state) => readOwnerCitations(state, citationOwnerKey));
  const drafts = useInlineCommentDraftStore((state) =>
    commentOwnerKey === null ? NO_DRAFTS : (state.draftsByOwner[commentOwnerKey] ?? NO_DRAFTS),
  );
  const { drafts: stores } = useClientConnection();
  const annotationStore = useBrowserAnnotationStore();
  const navigator = use(ChatCitationNavigatorContext);
  const annotations = useStore(annotationStore, (state) =>
    commentOwnerKey === null
      ? NO_ANNOTATIONS
      : (state.annotationsByOwner[commentOwnerKey] ?? NO_ANNOTATIONS),
  );
  const [unfolded, setUnfolded] = useState(false);
  const chat = { at: "chat", navigator } as const;
  const chips = [
    ...(citationOwnerKey === null
      ? []
      : citations.map((citation) => (
          <FeedbackItemChip
            key={citation.id}
            item={pendingPassageItem(citation, citationOwnerKey, stores.citations, chat)}
          />
        ))),
    ...(commentOwnerKey === null
      ? []
      : [
          ...drafts.map((draft) => (
            <FeedbackItemChip
              key={draft.id}
              item={pendingDiffItem(draft, commentOwnerKey, stores.inlineComments)}
            />
          )),
          ...annotations.map((annotation) => (
            <FeedbackItemChip
              key={annotation.id}
              item={pendingPageItem(annotation, commentOwnerKey, annotationStore)}
            />
          )),
        ]),
  ];
  if (chips.length === 0) return null;
  const folded = !unfolded && chips.length > SHOWN_CHIPS + 1;
  const hidden = folded ? chips.length - SHOWN_CHIPS : 0;
  return (
    <div
      role="group"
      aria-label="Feedback for the next message"
      className={`flex gap-1.5 px-2.5 pt-2.5 ${folded ? "flex-nowrap overflow-hidden" : "flex-wrap"}`}
    >
      {folded ? chips.slice(0, SHOWN_CHIPS) : chips}
      {hidden > 0 ? (
        <button
          type="button"
          className="inline-flex h-7 shrink-0 items-center rounded-md border border-border px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Show ${hidden} more feedback items`}
          onClick={() => setUnfolded(true)}
        >
          +{hidden}
        </button>
      ) : null}
    </div>
  );
}
