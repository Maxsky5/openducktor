import {
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  type WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { ClientConnection } from "../connection/client-connection";
import { loadEmbeddedRunnerId } from "../queries/runners";
import {
  type InlineCommentDraftStoreApi,
  sessionCommentOwnerKey,
} from "./inline-comment-draft-store";

type HostReads = Pick<ClientConnection, "host" | "queryClient">;

/** Removes the pending diff comments of a draft, and returns their number. */
export const removeDraftComments = (
  comments: InlineCommentDraftStoreApi,
  draft: WorkspaceSessionRefInput,
): number => {
  const ownerKey = sessionCommentOwnerKey(draft);
  const count = comments.getState().readOwner(ownerKey).length;
  if (count > 0) comments.getState().removeOwner(ownerKey);
  return count;
};

/** An older host runs no terminal or web page for a draft. */
export const hostRunsDraftTools = ({ host }: HostReads): boolean =>
  host.hasCapability?.(REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY) ?? true;

/** Closes the terminals and the web pages of a draft that has some. */
export const releaseHostDraftTools = async (
  { host, queryClient }: HostReads,
  draft: WorkspaceSessionRefInput,
): Promise<boolean> => {
  const runnerId = await loadEmbeddedRunnerId(queryClient);
  return host.client.workspaceSessionDraftRelease({ runnerId, ...draft });
};

/**
 * Closes the terminals and the web pages of a draft on the host. It rejects when one cannot close.
 * Returns false when the draft already has a session: its tools then stay with the session.
 */
export const releaseSessionDraftTools = async (
  connection: HostReads,
  draft: WorkspaceSessionRefInput,
): Promise<boolean> =>
  hostRunsDraftTools(connection) ? releaseHostDraftTools(connection, draft) : true;
