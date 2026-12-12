import type { RunnerId, WorkspaceSessionArchiveInput } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useClientConnection } from "../connection/client-connection-react";
import { errorMessage } from "../lib/errors";
import type { ArchiveFileDraft } from "../operations/background-operation-store";
import { filesystemQueryKeys } from "../queries/filesystem";
import { invalidateRepoBranchesQuery, resetGitWorkingDirectoryQueries } from "../queries/git";
import { terminalQueryKeys } from "../queries/terminals";
import { updateWorkspaceSessionQueries } from "../queries/workspace-sessions";

export type ArchiveWorkspaceSessionInput = WorkspaceSessionArchiveInput & {
  /** The runner of the checkout of the workspace. */
  runnerId: RunnerId;
};

export const useArchiveWorkspaceSession = (workspaceId: string, sessionId: string | null) => {
  const queryClient = useQueryClient();
  const { backgroundOperations, feedback, host } = useClientConnection();
  const isArchiving = () =>
    sessionId !== null &&
    backgroundOperations.isRunning({ workspaceId }, { kind: "chat", sessionId });
  const isPending = useSyncExternalStore(backgroundOperations.subscribe, isArchiving, isArchiving);

  return {
    isPending,
    /** Resolves true when the host archived the chat, and false when the archive failed. */
    submit(
      { runnerId, ...input }: ArchiveWorkspaceSessionInput,
      labels: { workspaceLabel: string; targetLabel: string },
      archiveDrafts?: readonly ArchiveFileDraft[],
    ): Promise<boolean> {
      const workspace = { workspaceId: input.workspaceId };
      const checkout = { runnerId, workspaceId: input.workspaceId };
      const target = { kind: "chat", sessionId: input.sessionId } as const;
      const clearedDirectories = new Set<string>();
      const reportRefreshFailure = (cause: unknown) => {
        feedback.show("error", "Could not refresh chat cleanup details", {
          description: errorMessage(cause),
        });
      };
      const clearRemovedWorktree = (path: string) => {
        for (const directory of [path, input.worktreeConfirmation?.workingDirectory]) {
          if (!directory || clearedDirectories.has(directory)) continue;
          clearedDirectories.add(directory);
          void Promise.all([
            resetGitWorkingDirectoryQueries(queryClient, checkout, directory),
            queryClient.resetQueries({
              queryKey: filesystemQueryKeys.treeRoot(runnerId, directory),
            }),
            queryClient.resetQueries({
              queryKey: filesystemQueryKeys.textFileRoot(runnerId, directory),
            }),
          ]).catch(reportRefreshFailure);
        }
      };
      return backgroundOperations
        .run(
          {
            workspace,
            target,
            action: "Archive session",
            ...labels,
            ...(archiveDrafts && { archiveDrafts }),
          },
          (tracking) => host.client.workspaceSessionArchive(input, tracking),
          {
            onProgress: (progress) => {
              const removedWorktree = progress.steps
                .flatMap((step) => step.resources ?? [])
                .find((resource) => resource.kind === "worktree" && resource.state === "removed");
              if (removedWorktree) clearRemovedWorktree(removedWorktree.value);
            },
            onSettled: () => {
              void Promise.all([
                invalidateRepoBranchesQuery(queryClient, checkout),
                queryClient.invalidateQueries({
                  queryKey: terminalQueryKeys.workspaceSession(input),
                }),
              ]).catch(reportRefreshFailure);
            },
          },
        )
        .then(
          (record) => {
            const target = record.executionTarget;
            if (
              input.removeWorktree &&
              target.kind === "local_worktree" &&
              target.worktreeState === "removed"
            ) {
              clearRemovedWorktree(target.workingDirectory);
            }
            updateWorkspaceSessionQueries(queryClient, input.workspaceId, record);
            return true;
          },
          () => false,
        );
    },
  };
};
