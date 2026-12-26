import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { releaseSessionDraftTools } from "@openducktor/frontend-core/drafts/session-draft-tools";
import type { SessionPanelOwner } from "@/features/session-panels/session-panel-layout";
import { sessionPanelLayoutStoreOf } from "@/features/session-panels/session-panel-layout-store";

/** The panel owner of a draft, and later of the session that it starts. */
export const sessionDraftPanelOwner = ({
  workspaceId,
  sessionId,
}: WorkspaceSessionRefInput): Extract<SessionPanelOwner, { kind: "chat" }> => ({
  kind: "chat",
  workspaceId,
  sessionId,
});

/**
 * Ends a draft that the user discards: it closes the tools of the draft, then removes the draft. A
 * draft whose session exists only leaves the draft list. It rejects when a terminal or a page
 * cannot close, and the draft then stays.
 */
export const endSessionDraft = async (
  connection: ClientConnection,
  draft: WorkspaceSessionRefInput,
): Promise<void> => {
  const drafts = connection.drafts.newWorkspaceSessions;
  if (await releaseSessionDraftTools(connection, draft)) drafts.discard(draft.sessionId);
  else drafts.retireStarted(draft)();
};

/** Removes the saved panels of a draft that ended without a session. */
export const forgetSessionDraftPanels = (
  connection: ClientConnection,
  draft: WorkspaceSessionRefInput,
): void => sessionPanelLayoutStoreOf(connection).removeOwner(sessionDraftPanelOwner(draft));
