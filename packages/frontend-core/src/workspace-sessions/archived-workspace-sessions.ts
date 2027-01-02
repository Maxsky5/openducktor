import type { GitTargetBranch, WorkspaceSession } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useHostClient } from "../connection/client-connection-react";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import { invalidateRepoBranchesQuery } from "../queries/git";
import { invalidateTerminalList } from "../queries/terminals";
import {
  updateWorkspaceSessionQueries,
  workspaceSessionQueryKeys,
} from "../queries/workspace-sessions";
import { workspaceSessionTitle } from "../sessions/agent-orchestrator/session-read-model/workspace-session-records";

export const ARCHIVED_CHATS_TEXT = {
  title: "Archived sessions",
  description: "Restore a session to return it to your workspace.",
  filterLabel: "Filter archived sessions",
  filterPlaceholder: "Filter by title, role, or path…",
  loading: "Loading archived sessions…",
  empty: "No archived sessions.",
  noMatch: "No sessions match your filter.",
  worktreeRemoved: "Worktree removed. Restore recreates it from the session's target branch.",
  sessionFolderDeleted: "Session folder deleted. Restore creates an empty folder.",
  restore: "Restore",
} as const;

/** The Custom Agent Role of a chat, or "No role". */
export const workspaceSessionRoleName = (record: WorkspaceSession): string =>
  record.roleSnapshot?.name ?? "No role";

/** Restore creates a fresh worktree for a chat whose worktree the archive removed. */
export const isArchivedWorktreeRemoved = (record: WorkspaceSession): boolean =>
  record.executionTarget.kind === "local_worktree" &&
  record.executionTarget.worktreeState === "removed";

/** Restore creates an empty folder for a No project session whose folder was deleted. */
export const isArchivedSessionFolderDeleted = (record: WorkspaceSession): boolean =>
  record.executionTarget.kind === "session_folder" &&
  record.executionTarget.folderState === "removed";

/** What a restore does without the files of the session, or null when the files exist. */
export const archivedSessionFilesNotice = (record: WorkspaceSession): string | null => {
  if (isArchivedWorktreeRemoved(record)) return ARCHIVED_CHATS_TEXT.worktreeRemoved;
  return isArchivedSessionFolderDeleted(record) ? ARCHIVED_CHATS_TEXT.sessionFolderDeleted : null;
};

/** Match the filter text against the title, the role, and the working directory of each chat. */
export const filterWorkspaceSessions = (
  records: readonly WorkspaceSession[],
  filter: string,
): WorkspaceSession[] => {
  const search = filter.trim().toLowerCase();
  return records.filter((record) =>
    [
      workspaceSessionTitle(record),
      workspaceSessionRoleName(record),
      record.executionTarget.workingDirectory,
    ].some((value) => value.toLowerCase().includes(search)),
  );
};

type RestoreWorkspaceSessionInput = {
  runnerId: string;
  sessionId: string;
  /** Saves this branch as the session target first. Restore recreates a removed worktree from it. */
  targetBranch?: GitTargetBranch;
};

/**
 * Restore an archived chat and refresh the chat lists, its terminals, and the branches. It
 * restores one chat at a time.
 */
export const useRestoreWorkspaceSession = (workspaceId: string) => {
  const host = useHostClient();
  const queryClient = useQueryClient();
  return useSingleFlightMutation({
    mutationFn: async ({ sessionId, targetBranch }: RestoreWorkspaceSessionInput) => {
      if (targetBranch) {
        const session = await host.workspaceSessionSetTargetBranch({
          workspaceId,
          sessionId,
          targetBranch,
        });
        updateWorkspaceSessionQueries(queryClient, workspaceId, session);
      }
      return host.workspaceSessionRestore({ workspaceId, sessionId });
    },
    onSuccess: async (session) => {
      updateWorkspaceSessionQueries(queryClient, workspaceId, session);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: workspaceSessionQueryKeys.list(workspaceId, true),
          exact: true,
        }),
        invalidateTerminalList(queryClient, {
          kind: "workspace_session",
          workspaceId,
          sessionId: session.id,
        }),
      ]);
    },
    onSettled: (_data, _error, { runnerId }) => {
      void invalidateRepoBranchesQuery(queryClient, { workspaceId, runnerId });
    },
  });
};
