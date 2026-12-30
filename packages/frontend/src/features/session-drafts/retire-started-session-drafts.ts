import type { FirstMessageComment, WorkspaceSessionRefInput } from "@openducktor/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { sessionCommentOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { useWorkspaceSessionDraftRefs } from "@openducktor/frontend-core/drafts/use-new-workspace-session-drafts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceSessionIdsQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { findDraftStartupAttempt } from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import { preserveUnsentDraft } from "@openducktor/frontend-core/workspace-sessions/create/launch-workspace-session-draft";
import { replaceEqualDeep, useQueries } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

/** Clears the comments that the first message carried. A comment that the user edited stays. */
const clearSentComments = (
  { inlineComments }: ClientConnection["drafts"],
  owner: WorkspaceSessionRefInput,
  sent: readonly FirstMessageComment[],
): void => {
  const ownerKey = sessionCommentOwnerKey(owner);
  const store = inlineComments.getState();
  const submissionId = store.beginSubmittingDrafts(
    ownerKey,
    store
      .readOwner(ownerKey)
      .filter(({ id, text }) => sent.some((comment) => comment.id === id && comment.text === text)),
  );
  if (submissionId !== null) store.completeSubmittingDrafts(submissionId);
};

/** The content that the composer saves, with attachments and references. */
const sameContent = (left: AgentChatComposerDraft, right: AgentChatComposerDraft): boolean =>
  replaceEqualDeep(left, right) === left;

/**
 * Removes a draft whose session exists without a start of this page, such as after a reload during
 * the start. The composer of the session gets the draft text, and the comments stay. The start can
 * still run on the host, so both go away only when the host confirms that the session got them.
 * Until the host answers, the saved draft stays, so another reload runs the same steps.
 */
export const retireStartedSessionDraft = async (
  { drafts, host }: ClientConnection,
  owner: WorkspaceSessionRefInput,
): Promise<void> => {
  const { workspaceId, sessionId } = owner;
  const saved = drafts.newWorkspaceSessions.getDraft(sessionId);
  if (saved?.workspaceId !== workspaceId) return;
  const chat = { workspaceId, workspaceSessionId: sessionId };
  if (draftHasMeaningfulContent(saved.composer))
    preserveUnsentDraft({ drafts }, workspaceId, sessionId, saved.composer, saved.options.runnerId);
  // An earlier load can have given the same content. Content that the user changed is not the
  // message.
  const sentVersion = sameContent(drafts.chat.hydrate(chat, null), saved.composer)
    ? drafts.chat.readVersion(chat)
    : null;
  const removeSavedDraft = drafts.newWorkspaceSessions.retireStarted(owner);
  const sentComments = await host.client.workspaceSessionFirstMessageComments(owner);
  removeSavedDraft();
  if (sentComments === null) return;
  clearSentComments(drafts, owner, sentComments);
  if (sentVersion !== null) drafts.chat.clear(chat, { onlyIfVersion: sentVersion });
};

/** Retires each draft whose session is in the session list of an open workspace. Renders nothing. */
export function RetireStartedSessionDrafts({
  openWorkspaceIds,
}: {
  openWorkspaceIds: readonly string[];
}): null {
  const connection = useClientConnection();
  const store = connection.drafts.newWorkspaceSessions;
  const drafts = useWorkspaceSessionDraftRefs();
  const workspaceIds = useMemo(
    () => openWorkspaceIds.filter((id) => drafts.some((draft) => draft.workspaceId === id)),
    [drafts, openWorkspaceIds],
  );
  const started = useQueries({
    queries: workspaceIds.map((workspaceId) => workspaceSessionIdsQueryOptions(workspaceId)),
    combine: (lists) =>
      workspaceIds.flatMap((workspaceId, index) => {
        const sessionIds = new Set(lists[index]?.data);
        return drafts.flatMap((draft) =>
          draft.workspaceId === workspaceId && sessionIds.has(draft.sessionId)
            ? [draft.sessionId]
            : [],
        );
      }),
  });
  useEffect(() => {
    for (const draftId of started) {
      const draft = store.getDraft(draftId);
      // A start of this page retires its own draft.
      if (!draft || findDraftStartupAttempt(connection.startupAttempts.getSnapshot(), draftId))
        continue;
      retireStartedSessionDraft(connection, {
        workspaceId: draft.workspaceId,
        sessionId: draftId,
      }).catch((cause: unknown) =>
        connection.feedback.show("error", "Could not check if your first message was sent", {
          description: `Look for it in the session before you send it again, or reload to check again. ${errorMessage(cause)}`,
        }),
      );
    }
  }, [connection, started, store]);
  return null;
}
