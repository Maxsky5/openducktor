import type { GitTargetBranch, RunnerWorkspaceRef, WorkspaceSession } from "@openducktor/contracts";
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
  restore: "Restore",
} as const;

/** The Custom Agent Role of a chat, or "No role". */
export const workspaceSessionRoleName = (record: WorkspaceSession): string =>
  record.roleSnapshot?.name ?? "No role";

/** Restore creates a fresh worktree for a chat whose worktree the archive removed. */
export const isArchivedWorktreeRemoved = (record: WorkspaceSession): boolean =>
  record.executionTarget.kind === "local_worktree" &&
  record.executionTarget.worktreeState === "removed";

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
  sessionId: string;
  /** Saves this branch as the session target first. Restore recreates a removed worktree from it. */
  targetBranch?: GitTargetBranch;
};

/**
 * Restore an archived chat and refresh the chat lists, its terminals, and the branches. It
 * restores one chat at a time.
 */
export const useRestoreWorkspaceSession = (
  checkout: RunnerWorkspaceRef,
  {
    onRestored,
  }: {
    /** Runs also when the view that started the restore is gone. */
    onRestored?: (session: WorkspaceSession) => void;
  } = {},
) => {
  const { workspaceId } = checkout;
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
      onRestored?.(session);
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
    onSettled: () => {
      void invalidateRepoBranchesQuery(queryClient, checkout);
    },
  });
};
