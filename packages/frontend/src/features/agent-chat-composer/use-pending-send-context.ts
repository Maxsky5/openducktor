import { useMemo } from "react";
import type { AgentChatComposerModel } from "@/components/features/agents/agent-chat/agent-chat.types";
import { useBrowserAnnotationComposer } from "@/features/browser-annotations";
import type { ChatCitationOwner } from "@openducktor/frontend-core/citations/chat-citation-storage";
import type { InlineCommentOwner } from "@openducktor/frontend-core/drafts/inline-comment-owner";
import type { AppVisibility } from "@openducktor/frontend-core/platform/app-visibility";
import { useChatPendingItems } from "@openducktor/frontend-core/sessions/composer/use-chat-pending-items";
import type { AgentChatPendingSendGroup } from "@openducktor/frontend-core/sessions/send/agent-chat.types";

/**
 * Adds the pending review comments and browser annotations of a task or Workspace Session, and the
 * pending citations of the chat, to the next regular message from any of its sessions. The
 * annotations come after the review comments and the citations.
 */
export function usePendingSendContext({
  owner,
  citationOwner,
  workingDirectory,
  typedGoalIsCommand,
  onSend,
  visibility,
}: {
  owner: InlineCommentOwner | null;
  /** The chat whose next message carries the citations, or null for a chat without a session. */
  citationOwner: ChatCitationOwner | null;
  /** Source paths inside this directory show relative to it. */
  workingDirectory: string | null;
  /** True when a typed `/goal` runs as the command, which carries no pending item. */
  typedGoalIsCommand: boolean;
  onSend: AgentChatComposerModel["onSend"];
  /** The review comments and citations are written when the app hides. */
  visibility: AppVisibility;
}): {
  pendingSendItems: readonly AgentChatPendingSendGroup[];
  citationOwnerKey: string | null;
  commentOwnerKey: string | null;
  onSend: AgentChatComposerModel["onSend"];
} {
  const annotations = useBrowserAnnotationComposer({ owner, workingDirectory, onSend });
  const chatItems = useChatPendingItems({
    commentOwner: owner,
    citationOwner,
    typedGoalIsCommand,
    onSend: annotations.onSend,
    visibility,
  });
  const annotationGroup = annotations.pendingSendItems;
  const pendingSendItems = useMemo(
    () =>
      annotationGroup === null
        ? chatItems.pendingSendItems
        : [...chatItems.pendingSendItems, annotationGroup],
    [annotationGroup, chatItems.pendingSendItems],
  );

  return useMemo(() => ({ ...chatItems, pendingSendItems }), [chatItems, pendingSendItems]);
}
