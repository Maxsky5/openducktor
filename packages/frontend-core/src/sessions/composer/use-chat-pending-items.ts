import { useCallback, useMemo } from "react";
import { formatCitationsBlock } from "../../citations/chat-citation-block";
import type { ChatCitationOwner } from "../../citations/chat-citation-storage";
import {
  type ChatCitationStoreApi,
  toChatCitationOwnerKey,
} from "../../citations/chat-citation-store";
import { useClientConnection } from "../../connection/client-connection-react";
import {
  type InlineCommentDraftStoreApi,
  toInlineCommentDraftOwnerKey,
} from "../../drafts/inline-comment-draft-store";
import type { InlineCommentOwner } from "../../drafts/inline-comment-owner";
import { formatReviewCommentsBlock } from "../../drafts/review-comment-message";
import type { AppVisibility } from "../../platform/app-visibility";
import { promoteTypedGoalCommand } from "../goals/goal-send-rules";
import type { AgentChatPendingSendGroup, AgentChatSend } from "../send/agent-chat.types";
import {
  type PendingSendCopy,
  type PendingSendSource,
  usePendingSendComposer,
} from "./use-pending-send-composer";

const CITATION_COPY: PendingSendCopy = {
  key: "citations",
  itemName: "citation",
  label: (count) => `${count} pending cited ${count === 1 ? "passage" : "passages"}`,
  warnings: {
    oversized: "These cited passages are too large to save for later.",
    storage_unavailable: "These cited passages are not saved for this session.",
  },
};

const REVIEW_COMMENT_COPY: PendingSendCopy = {
  key: "review_comments",
  itemName: "comment",
  label: (count) => `${count} pending review ${count === 1 ? "comment" : "comments"}`,
  warnings: {
    oversized: "These comments are too large to save for later.",
    storage_unavailable: "These comments are not saved for this session.",
  },
};

const citationSendSource = (store: ChatCitationStoreApi): PendingSendSource => ({
  subscribe: store.subscribe,
  hydrate: (ownerKey) => store.getState().hydrate(ownerKey),
  flush: () => store.getState().flush(),
  count: (ownerKey) => store.getState().getPendingCitations(ownerKey).length,
  warning: (ownerKey) => store.getState().getPersistenceWarning(ownerKey),
  lock: (ownerKey) => {
    const state = store.getState();
    const pending = state.getPendingCitations(ownerKey);
    return {
      block: formatCitationsBlock(pending),
      submissionId: state.beginSubmittingCitations(
        ownerKey,
        pending.map(({ id, revision }) => ({ id, revision })),
      ),
    };
  },
  complete: (submissionId) => store.getState().completeSubmittingCitations(submissionId),
  restore: (submissionId) => store.getState().restoreSubmittingCitations(submissionId),
});

const reviewCommentSendSource = (store: InlineCommentDraftStoreApi): PendingSendSource => ({
  subscribe: store.subscribe,
  hydrate: (ownerKey) => store.getState().hydrate(ownerKey),
  flush: () => store.getState().flush(),
  count: (ownerKey) => store.getState().getDraftCount(ownerKey),
  warning: (ownerKey) => store.getState().getPersistenceWarning(ownerKey),
  lock: (ownerKey) => {
    const state = store.getState();
    const pending = state.getPendingDrafts(ownerKey);
    return {
      block: formatReviewCommentsBlock(pending),
      submissionId: state.beginSubmittingDrafts(
        ownerKey,
        pending.map(({ id, revision }) => ({ id, revision })),
      ),
    };
  },
  complete: (submissionId) => store.getState().completeSubmittingDrafts(submissionId),
  restore: (submissionId) => store.getState().restoreSubmittingDrafts(submissionId),
});

/**
 * Adds the pending review comments of the owner and the pending citations of the chat to the next
 * regular message. The review comments wrap the citations, so the message text has the user text,
 * the review comments, and the citations block, in this order. `onSend` sends the result.
 *
 * A typed `/goal` that runs as the command becomes the command before the items join the text, so
 * it carries none of them, like a `/goal` from the menu. This also covers the items that the given
 * `onSend` adds.
 */
export function useChatPendingItems({
  commentOwner,
  citationOwner,
  typedGoalIsCommand,
  onSend,
  visibility,
}: {
  commentOwner: InlineCommentOwner | null;
  /** The chat whose next message carries the citations, or null for a chat without a session. */
  citationOwner: ChatCitationOwner | null;
  typedGoalIsCommand: AgentChatSend["typedGoalIsCommand"];
  onSend: AgentChatSend["onSend"];
  /** The review comments and citations are written when the app hides, and also on unmount. */
  visibility: AppVisibility;
}): {
  /** The review comments, then the citations. */
  pendingSendItems: readonly AgentChatPendingSendGroup[];
  citationOwnerKey: string | null;
  /** The owner key of the review comments, or null without an owner. */
  commentOwnerKey: string | null;
  onSend: AgentChatSend["onSend"];
} {
  const { drafts } = useClientConnection();
  const citationSource = useMemo(() => citationSendSource(drafts.citations), [drafts.citations]);
  const commentSource = useMemo(
    () => reviewCommentSendSource(drafts.inlineComments),
    [drafts.inlineComments],
  );
  const citationOwnerKey = toChatCitationOwnerKey(citationOwner);
  const commentOwnerKey = toInlineCommentDraftOwnerKey(commentOwner);
  const citations = usePendingSendComposer({
    source: citationSource,
    ownerKey: citationOwnerKey,
    copy: CITATION_COPY,
    onSend,
    visibility,
  });
  const reviewComments = usePendingSendComposer({
    source: commentSource,
    ownerKey: commentOwnerKey,
    copy: REVIEW_COMMENT_COPY,
    onSend: citations.onSend,
    visibility,
  });
  const reviewGroup = reviewComments.pendingSendItems;
  const citationGroup = citations.pendingSendItems;
  const pendingSendItems = useMemo(
    () =>
      [reviewGroup, citationGroup].filter(
        (group): group is AgentChatPendingSendGroup => group !== null,
      ),
    [citationGroup, reviewGroup],
  );
  const sendWithItems = reviewComments.onSend;
  const sendDraft = useCallback<AgentChatSend["onSend"]>(
    (draft, mode) =>
      sendWithItems(typedGoalIsCommand ? promoteTypedGoalCommand(draft) : draft, mode),
    [sendWithItems, typedGoalIsCommand],
  );
  return useMemo(
    () => ({ pendingSendItems, citationOwnerKey, commentOwnerKey, onSend: sendDraft }),
    [citationOwnerKey, commentOwnerKey, pendingSendItems, sendDraft],
  );
}
