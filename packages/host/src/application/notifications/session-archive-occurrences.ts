import type { NotificationOccurrence, WorkspaceSession } from "@openducktor/contracts";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import type { ServerCatalogRepo } from "../../ports/settings-config-port";

type NotificationWorkspace = Pick<ServerCatalogRepo, "workspaceId" | "workspaceName">;

/** A session whose pull request merged, but whose archive or worktree removal failed. */
export type SessionAutoArchiveFailure = {
  session: WorkspaceSession;
  message: string;
  failedAt: string;
};

/** The longest status that a notification occurrence keeps. */
const STATUS_LIMIT = 240;

/** **Session archived** opens the session in Archived sessions. */
export const sessionAutoArchivedOccurrence = (
  { workspaceId, workspaceName }: NotificationWorkspace,
  session: WorkspaceSession,
): NotificationOccurrence => ({
  occurrenceId: `session.auto_archived:${workspaceId}:${session.id}:${session.archivedAt}`,
  kind: "session.auto_archived",
  workspaceId,
  repositoryLabel: workspaceName,
  sessionLabel: displayTitle(session),
  status: "Its pull request merged, so OpenDucktor archived the session.",
  navigationTarget: { type: "archived_workspace_session", workspaceId, sessionId: session.id },
});

/**
 * **Session not archived** names the session and the reason, and opens the session. The pull
 * request sync checks only started sessions, so a draft has no occurrence.
 */
export const sessionAutoArchiveBlockedOccurrence = (
  { workspaceId, workspaceName }: NotificationWorkspace,
  { session, message, failedAt }: SessionAutoArchiveFailure,
): NotificationOccurrence | null => {
  if (session.externalSessionId === null) return null;
  const status = `Its pull request merged, but the session was not archived. ${message}`;
  return {
    occurrenceId: `session.auto_archive_blocked:${workspaceId}:${session.id}:${failedAt}`,
    kind: "session.auto_archive_blocked",
    workspaceId,
    repositoryLabel: workspaceName,
    sessionLabel: displayTitle(session),
    status: status.length > STATUS_LIMIT ? `${status.slice(0, STATUS_LIMIT - 3)}...` : status,
    navigationTarget: {
      type: "agent_session",
      workspaceId,
      session: {
        runnerId: session.runnerId,
        runtimeKind: session.runtimeKind,
        workingDirectory: session.executionTarget.workingDirectory,
        externalSessionId: session.externalSessionId,
      },
    },
  };
};
