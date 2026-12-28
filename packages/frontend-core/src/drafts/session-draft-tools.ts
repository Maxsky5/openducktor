import {
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
  type RunnerSummary,
  type WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { ClientConnection } from "../connection/client-connection";
import { embeddedRunner } from "../connection/runner-selection";
import { runnersListQueryOptions } from "../queries/runners";
import {
  type InlineCommentDraftStoreApi,
  sessionCommentOwnerKey,
} from "./inline-comment-draft-store";
import type { SessionDraftRef } from "./new-workspace-session-draft-store";

type HostReads = Pick<ClientConnection, "host" | "queryClient" | "drafts" | "feedback">;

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
const hostRunsDraftTools = ({ host }: HostReads): boolean =>
  host.hasCapability?.(REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY) ?? true;

/** The runner that runs the terminals and the web pages of a draft, or null when it runs none. */
const draftToolsRunner = async (
  { queryClient, drafts }: HostReads,
  { sessionId, runnerId }: SessionDraftRef,
): Promise<RunnerSummary | null> => {
  const list = await queryClient.ensureQueryData(runnersListQueryOptions());
  const savedId = runnerId ?? drafts.newWorkspaceSessions.getDraft(sessionId)?.options.runnerId;
  // A draft of an earlier app version has no runner. Its tools run on the computer of the host.
  const runner = savedId
    ? list.runners.find((row) => row.runnerId === savedId)
    : embeddedRunner(list);
  return runner?.capabilities.includes(RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY) ? runner : null;
};

/**
 * Closes the terminals and the web pages of a draft that has some. An offline runner cannot close
 * them, but it does not hold the draft.
 */
export const releaseHostDraftTools = async (
  connection: HostReads,
  draft: SessionDraftRef,
): Promise<boolean> => {
  const { host, drafts, feedback } = connection;
  const { workspaceId, sessionId } = draft;
  const runner = await draftToolsRunner(connection, draft);
  if (runner === null) return true;
  if (runner.status === "online")
    return host.client.workspaceSessionDraftRelease({
      runnerId: runner.runnerId,
      workspaceId,
      sessionId,
    });
  const hasTools = drafts.newWorkspaceSessions
    .draftsWithHostTools()
    .some((entry) => entry.sessionId === sessionId);
  if (hasTools && runner.status !== "revoked")
    feedback.show("warning", `Terminals can still run on ${runner.displayName}`, {
      description: "It is offline, so the app could not close them. Restart it to stop them.",
    });
  return true;
};

/**
 * Closes the terminals and the web pages of a draft on its runner. It rejects when one cannot
 * close. Returns false when the draft already has a session: its tools then stay with the session.
 */
export const releaseSessionDraftTools = async (
  connection: HostReads,
  draft: SessionDraftRef,
): Promise<boolean> =>
  hostRunsDraftTools(connection) ? releaseHostDraftTools(connection, draft) : true;

/** The number of draft terminals that run a command. An offline runner cannot tell. */
export const countBusyDraftTerminals = async (
  connection: HostReads,
  draft: WorkspaceSessionRefInput,
): Promise<number> => {
  if (!hostRunsDraftTools(connection)) return 0;
  const runner = await draftToolsRunner(connection, draft);
  if (runner?.status !== "online") return 0;
  const { workspaceId, sessionId } = draft;
  const busy = await connection.host.client.workspaceSessionDraftBusyTerminals({
    runnerId: runner.runnerId,
    workspaceId,
    sessionId,
  });
  return busy.length;
};
