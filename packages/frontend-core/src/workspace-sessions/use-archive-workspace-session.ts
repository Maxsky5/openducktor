import {
  BACKGROUND_OPERATION_EVENT_STREAM_NAME,
  type RunnerId,
  type WorkspaceSessionArchiveInput,
} from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useClientConnection } from "../connection/client-connection-react";
import { errorMessage } from "../lib/errors";
import type { ArchiveFileDraft, BackgroundAttempt } from "../operations/background-operation-store";
import { filesystemQueryKeys } from "../queries/filesystem";
import { invalidateRepoBranchesQuery, resetGitWorkingDirectoryQueries } from "../queries/git";
import { terminalQueryKeys } from "../queries/terminals";
import {
  updateWorkspaceSessionQueries,
  workspaceSessionQueryKeys,
} from "../queries/workspace-sessions";

export type ArchiveWorkspaceSessionInput = WorkspaceSessionArchiveInput & {
  /** The runner of the checkout of the workspace. */
  runnerId: RunnerId;
};

/** The host releases the family before it publishes the archived record. Keep the open
 * view from reattaching it in that interval, even when another device started the archive. */
export function useWorkspaceSessionClosing(workspaceId: string, sessionId: string | null) {
  const { host, feedback } = useClientConnection();
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void host
      .subscribeBackgroundOperationProgress((event) => {
        if (!active) return;
        if (!("channel" in event)) {
          if (
            event.kind === "reconnected" &&
            (event.hostChanged ||
              event.missedEventNames.includes(BACKGROUND_OPERATION_EVENT_STREAM_NAME))
          )
            setClosing(false);
          return;
        }
        const { workspace, target, phase } = event.payload;
        if (
          workspace.workspaceId !== workspaceId ||
          target.kind !== "chat" ||
          target.sessionId !== sessionId
        )
          return;
        // Success can precede the session list update. Resume only on failure or a new visit.
        if (phase !== "succeeded") setClosing(phase === "running");
      })
      .then(
        (stop) => {
          if (active) unsubscribe = stop;
          else stop();
        },
        (cause: unknown) => {
          if (active)
            feedback.show("error", "Could not follow session archives", {
              description: errorMessage(cause),
            });
        },
      );
    return () => {
      active = false;
      unsubscribe?.();
      setClosing(false);
    };
  }, [feedback, host, sessionId, workspaceId]);
  return closing;
}

const useWorkspaceSessionArchiveSubmitter = () => {
  const queryClient = useQueryClient();
  const { backgroundOperations, feedback, host } = useClientConnection();
  return (
    { runnerId, ...input }: WorkspaceSessionArchiveInput & { runnerId?: RunnerId | undefined },
    labels: { workspaceLabel?: string | undefined; targetLabel?: string | undefined },
    drafts?: {
      archiveDrafts?: readonly ArchiveFileDraft[] | undefined;
      retainedArchiveDraftFileIds?: readonly string[] | undefined;
    },
  ): Promise<boolean> => {
    const workspace = { workspaceId: input.workspaceId };
    const checkout = runnerId ? { runnerId, workspaceId: input.workspaceId } : null;
    const target = { kind: "chat", sessionId: input.sessionId } as const;
    const clearedDirectories = new Set<string>();
    const reportRefreshFailure = (cause: unknown) => {
      feedback.show("error", "Could not refresh after archive", {
        description: errorMessage(cause),
      });
    };
    const clearRemovedFolder = (path: string) => {
      if (!checkout) return;
      for (const directory of [path, input.worktreeConfirmation?.workingDirectory]) {
        if (!directory || clearedDirectories.has(directory)) continue;
        clearedDirectories.add(directory);
        void Promise.all([
          resetGitWorkingDirectoryQueries(queryClient, checkout, directory),
          queryClient.resetQueries({
            queryKey: filesystemQueryKeys.treeRoot(checkout.runnerId, directory),
          }),
          queryClient.resetQueries({
            queryKey: filesystemQueryKeys.textFileRoot(checkout.runnerId, directory),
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
          ...(labels.workspaceLabel !== undefined && { workspaceLabel: labels.workspaceLabel }),
          ...(labels.targetLabel !== undefined && { targetLabel: labels.targetLabel }),
          ...(drafts?.archiveDrafts &&
            drafts.archiveDrafts.length > 0 && { archiveDrafts: drafts.archiveDrafts }),
          ...(drafts?.retainedArchiveDraftFileIds &&
            drafts.retainedArchiveDraftFileIds.length > 0 && {
              retainedArchiveDraftFileIds: drafts.retainedArchiveDraftFileIds,
            }),
        },
        async (tracking) => {
          const record = await host.client.workspaceSessionArchive(input, tracking);
          // The session lists show the chat again when the operation ends, so its record goes first.
          updateWorkspaceSessionQueries(queryClient, input.workspaceId, record);
          return record;
        },
        {
          onProgress: (progress) => {
            const removedWorktree = progress.steps
              .flatMap((step) => step.resources ?? [])
              .find((resource) => resource.kind === "worktree" && resource.state === "removed");
            if (removedWorktree) clearRemovedFolder(removedWorktree.value);
          },
          onSettled: () => {
            void Promise.all([
              ...(checkout ? [invalidateRepoBranchesQuery(queryClient, checkout)] : []),
              queryClient.invalidateQueries({
                queryKey: terminalQueryKeys.workspaceSession(input),
              }),
            ]).catch(reportRefreshFailure);
          },
        },
      )
      .then(
        (record) => {
          const executionTarget = record.executionTarget;
          if (
            input.removeWorktree &&
            executionTarget.kind === "local_worktree" &&
            executionTarget.worktreeState === "removed"
          ) {
            clearRemovedFolder(executionTarget.workingDirectory);
          }
          if (input.removeSessionFolder) {
            clearRemovedFolder(input.removeSessionFolder.workingDirectory);
            // The other archived sessions of the folder lost it too.
            void queryClient
              .invalidateQueries({
                queryKey: workspaceSessionQueryKeys.list(input.workspaceId, true),
                exact: true,
              })
              .catch(reportRefreshFailure);
          }
          return true;
        },
        () => false,
      );
  };
};

export const useArchiveWorkspaceSession = (workspaceId: string, sessionId: string | null) => {
  const { backgroundOperations } = useClientConnection();
  const submit = useWorkspaceSessionArchiveSubmitter();
  const isArchiving = () =>
    sessionId !== null &&
    backgroundOperations.isRunning({ workspaceId }, { kind: "chat", sessionId });
  const isPending = useSyncExternalStore(backgroundOperations.subscribe, isArchiving, isArchiving);

  return {
    isPending,
    /** Resolves true when the host archived the chat, and false when the archive failed. */
    submit(
      input: ArchiveWorkspaceSessionInput,
      labels: { workspaceLabel: string; targetLabel: string },
      archiveDrafts?: readonly ArchiveFileDraft[],
    ): Promise<boolean> {
      return submit(input, labels, { archiveDrafts });
    },
  };
};

/**
 * Archives a chat and keeps its files, directly from a failed archive attempt whose worktree,
 * branch, or session folder cleanup failed, preserving any retained editor drafts from that attempt.
 */
export const useArchiveWorkspaceSessionKeepingWorktree = (): ((
  attempt: BackgroundAttempt,
) => Promise<boolean>) => {
  const submit = useWorkspaceSessionArchiveSubmitter();
  return (attempt: BackgroundAttempt): Promise<boolean> => {
    if (attempt.target.kind !== "chat") return Promise.resolve(false);
    const { workspace, target, workspaceLabel, targetLabel, archiveDraftFileIds } = attempt;
    return submit(
      {
        workspaceId: workspace.workspaceId,
        sessionId: target.sessionId,
        confirmStop: true,
        removeWorktree: false,
      },
      { workspaceLabel, targetLabel },
      { retainedArchiveDraftFileIds: archiveDraftFileIds },
    );
  };
};
