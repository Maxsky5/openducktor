import { resolveWorkspacePathQueryOptions } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { connectionOf } from "@openducktor/frontend-core/connection/client-connection";
import {
  runnersListQueryOptions,
  requireSelectedRunner,
} from "@openducktor/frontend-core/queries/runners";
import { invalidateGitlabQueries } from "@openducktor/frontend-core/queries/gitlab";
import type {
  IncompleteWorkspaceRemoval,
  WorkspaceCatalog,
  WorkspaceLifecycleTargetInput,
  WorkspacePathResolution,
  WorkspaceRecord,
  WorkspaceRemovalInput,
  WorkspaceProviderSetupCommit,
} from "@openducktor/contracts";
import {
  isCancelledError,
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { repositoryGitProviderContextQueryKeys } from "@openducktor/frontend-core/queries/git-provider-context";
import type { ActiveWorkspace, WorkspaceActions } from "@/types/state-slices";
import {
  dropWorkspaceQueries,
  dropWorkspaceConfigQueries,
  invalidateWorkspaceCaches,
  isNoProjectListed,
  invalidateWorkspaceSettingsSnapshot,
  pruneWorkspaceConfigQueries,
  workspaceCatalogQueryOptions,
  workspaceListQueryOptions,
  workspaceQueryKeys,
  writeWorkspaceCatalogToQuery,
  writeWorkspaceListToQuery,
} from "@openducktor/frontend-core/queries/workspace";
import {
  hasNoProject,
  hasRepository,
  UNUSED_NO_PROJECT_WORKSPACE,
} from "@openducktor/frontend-core/workspaces/workspace-functions";
import { shouldResetBranchStateForWorkspaceChange } from "./workspace-operations-model";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseWorkspaceSelectionOperationsArgs = {
  activeWorkspace: ActiveWorkspace | null;
  setActiveWorkspace: (workspace: ActiveWorkspace | null) => void;
  clearTaskData: () => void;
  clearBranchData: (workspaceId?: string | null) => void;
};

export type UseWorkspaceSelectionOperationsResult = WorkspaceActions & {
  workspaces: WorkspaceRecord[];
  closedWorkspaces: WorkspaceRecord[];
  incompleteRemovals: IncompleteWorkspaceRemoval[];
  hasLoadedWorkspaceList: boolean;
  /** True when the open and closed workspace lists both loaded and neither list is fetching. */
  workspaceRecordsAreCurrent: boolean;
  isLoadingWorkspaces: boolean;
  workspaceLoadError: Error | null;
  isSwitchingWorkspace: boolean;
  refreshWorkspaces: () => Promise<void>;
  applyWorkspaceRecords: (records: WorkspaceRecord[]) => void;
};

const orderWorkspaceRecords = (
  records: WorkspaceRecord[],
  workspaceIds: string[],
): WorkspaceRecord[] | null => {
  const recordsById = new Map(records.map((record) => [record.workspaceId, record]));
  const orderedRecords = workspaceIds.flatMap((workspaceId) => recordsById.get(workspaceId) ?? []);
  const hasSameWorkspaces =
    records.length === workspaceIds.length && orderedRecords.length === records.length;
  return hasSameWorkspaces ? orderedRecords : null;
};

const restoreWorkspaceOrder = (
  records: WorkspaceRecord[],
  order: WorkspaceRecord[],
): WorkspaceRecord[] => {
  const recordsById = new Map(records.map((record) => [record.workspaceId, record]));
  const orderedRecords = order.flatMap((record) => {
    const currentRecord = recordsById.get(record.workspaceId);
    return currentRecord ? [currentRecord] : [];
  });

  const orderedIds = new Set(orderedRecords.map((record) => record.workspaceId));
  return [...orderedRecords, ...records.filter((record) => !orderedIds.has(record.workspaceId))];
};

const resolveActiveWorkspaceFromRecords = ({
  records,
  activeWorkspace,
}: {
  records: WorkspaceRecord[];
  activeWorkspace: ActiveWorkspace | null;
}): WorkspaceRecord | ActiveWorkspace | null => {
  const activeRecord = records.find((entry) => entry.isActive);
  if (activeRecord) {
    return activeRecord;
  }

  if (!activeWorkspace) {
    return null;
  }

  return (
    records.find((entry) => entry.workspaceId === activeWorkspace.workspaceId) ?? activeWorkspace
  );
};

/** True while only this client selects No project, because the host did not create it yet. */
const isLocalSelection = (activeWorkspace: ActiveWorkspace | null): boolean =>
  activeWorkspace === UNUSED_NO_PROJECT_WORKSPACE;

const ignoreCancelledError = (error: Error | null): Error | null =>
  error && isCancelledError(error) ? null : error;

const refreshAfterRemovalFailure = async (queryClient: QueryClient): Promise<void> => {
  try {
    await invalidateWorkspaceCaches(queryClient);
  } catch (error) {
    toast.error("Workspace removal failed, and workspace refresh also failed", {
      description: errorMessage(error),
    });
  }
};

export function useWorkspaceSelectionOperations({
  activeWorkspace,
  setActiveWorkspace,
  clearTaskData,
  clearBranchData,
}: UseWorkspaceSelectionOperationsArgs): UseWorkspaceSelectionOperationsResult {
  const queryClient = useQueryClient();
  const hostClient = useHostClient();
  const [isSwitchingWorkspace, setIsSwitchingWorkspace] = useState(false);
  const workspaceSwitchVersionRef = useRef(0);
  const workspaceReorderVersionRef = useRef(0);
  const workspaceLifecycleInFlightRef = useRef(false);
  const activeWorkspaceRef = useRef(activeWorkspace);
  const workspaceListQuery = useQuery({
    ...workspaceListQueryOptions(),
    queryFn: async () =>
      (await queryClient.fetchQuery(workspaceCatalogQueryOptions())).openWorkspaces,
  });
  const workspaceCatalogQuery = useQuery(workspaceCatalogQueryOptions());
  const workspaces = workspaceListQuery.data ?? [];
  const closedWorkspaces = workspaceCatalogQuery.data?.closedWorkspaces ?? [];
  const incompleteRemovals = workspaceCatalogQuery.data?.incompleteRemovals ?? [];
  const workspaceLoadError =
    ignoreCancelledError(workspaceListQuery.error) ??
    ignoreCancelledError(workspaceCatalogQuery.error);

  useLayoutEffect(() => {
    activeWorkspaceRef.current = activeWorkspace;
  }, [activeWorkspace]);

  const clearStateForWorkspaceTransition = useCallback(
    (nextWorkspace: ActiveWorkspace | WorkspaceRecord | null): void => {
      const previousWorkspaceId = activeWorkspaceRef.current?.workspaceId ?? null;
      const nextWorkspaceId = nextWorkspace?.workspaceId ?? null;

      clearTaskData();
      if (shouldResetBranchStateForWorkspaceChange(previousWorkspaceId, nextWorkspaceId)) {
        clearBranchData(nextWorkspaceId);
      }
    },
    [clearBranchData, clearTaskData],
  );

  const applyWorkspaceRecord = useCallback(
    (record: WorkspaceRecord): void => {
      writeWorkspaceListToQuery(queryClient, (current = []) => {
        const next = current.map((entry) => {
          if (entry.workspaceId === record.workspaceId) {
            return record;
          }

          if (!record.isActive || !entry.isActive) {
            return entry;
          }

          return {
            ...entry,
            isActive: false,
          };
        });

        if (next.some((entry) => entry.workspaceId === record.workspaceId)) {
          return next;
        }

        return [...next, record];
      });

      if (record.isActive) {
        if (record.workspaceId !== activeWorkspaceRef.current?.workspaceId) {
          clearStateForWorkspaceTransition(record);
        }
        setActiveWorkspace(record);
      }
    },
    [clearStateForWorkspaceTransition, queryClient, setActiveWorkspace],
  );

  const selectNoProjectLocally = useCallback((): void => {
    clearStateForWorkspaceTransition(UNUSED_NO_PROJECT_WORKSPACE);
    setActiveWorkspace(UNUSED_NO_PROJECT_WORKSPACE);
  }, [clearStateForWorkspaceTransition, setActiveWorkspace]);

  const selectWorkspace = useCallback<WorkspaceActions["selectWorkspace"]>(
    async (workspaceId, onSelected, options): Promise<void> => {
      const switchVersion = ++workspaceSwitchVersionRef.current;
      const immediate = options?.immediate === true;
      if (
        !hasRepository({ workspaceId }) &&
        !options?.createNoProject &&
        !isNoProjectListed(queryClient)
      ) {
        const apply = () => {
          // This selection replaces a pending switch.
          setIsSwitchingWorkspace(false);
          selectNoProjectLocally();
          onSelected?.();
        };
        if (immediate) apply();
        else startTransition(apply);
        return;
      }

      if (!immediate) {
        // The flag renders with the new workspace, so the host request starts before any render.
        startTransition(() => setIsSwitchingWorkspace(true));
      }

      try {
        const selectedWorkspace = await hostClient.workspaceSelect(workspaceId);

        if (workspaceSwitchVersionRef.current === switchVersion) {
          const apply = () => {
            applyWorkspaceRecord(selectedWorkspace);
            onSelected?.();
          };
          if (immediate) {
            apply();
          } else {
            // Keep the route and workspace in the same render when opening a session.
            startTransition(apply);
          }
        }
      } catch (error) {
        if (workspaceSwitchVersionRef.current === switchVersion) {
          toast.error("Failed to switch workspace", {
            description: errorMessage(error),
          });
          throw error;
        }
      } finally {
        if (!immediate && workspaceSwitchVersionRef.current === switchVersion) {
          startTransition(() => setIsSwitchingWorkspace(false));
        }
      }
    },
    [applyWorkspaceRecord, hostClient, queryClient, selectNoProjectLocally],
  );

  // False for each other workspace, so a switch between them keeps the callbacks below stable.
  const waitsForSwitch = isSwitchingWorkspace && isLocalSelection(activeWorkspace);
  const applyActiveWorkspaceFromRecords = useCallback(
    (records: WorkspaceRecord[]): void => {
      if (isLocalSelection(activeWorkspaceRef.current)) {
        // The first start creates No project on the host, which then also takes the selection. A
        // pending switch to another workspace replaces it. Selection reports host failures.
        if (!waitsForSwitch && hasNoProject(records))
          void selectWorkspace(UNUSED_NO_PROJECT_WORKSPACE.workspaceId, undefined, {
            immediate: true,
          }).catch(() => {});
        return;
      }
      const selectedWorkspace = resolveActiveWorkspaceFromRecords({
        records,
        activeWorkspace: activeWorkspaceRef.current,
      });
      if (selectedWorkspace?.workspaceId !== activeWorkspaceRef.current?.workspaceId) {
        clearStateForWorkspaceTransition(selectedWorkspace);
      }
      setActiveWorkspace(selectedWorkspace);
    },
    [clearStateForWorkspaceTransition, selectWorkspace, setActiveWorkspace, waitsForSwitch],
  );

  const applyWorkspaceRecords = useCallback(
    (records: WorkspaceRecord[]): void => {
      writeWorkspaceListToQuery(queryClient, records);
      applyActiveWorkspaceFromRecords(records);
    },
    [applyActiveWorkspaceFromRecords, queryClient],
  );

  const applyLifecycleCatalog = useCallback(
    (
      catalog: WorkspaceCatalog,
      { keepsLocalSelection }: { keepsLocalSelection: boolean },
    ): void => {
      writeWorkspaceCatalogToQuery(queryClient, catalog);
      writeWorkspaceListToQuery(queryClient, catalog.openWorkspaces);
      if (keepsLocalSelection && isLocalSelection(activeWorkspaceRef.current)) return;
      const selected = catalog.openWorkspaces.find((workspace) => workspace.isActive) ?? null;
      if (selected?.workspaceId !== activeWorkspaceRef.current?.workspaceId) {
        clearStateForWorkspaceTransition(selected);
      }
      setActiveWorkspace(selected);
    },
    [clearStateForWorkspaceTransition, queryClient, setActiveWorkspace],
  );

  useLayoutEffect(() => {
    if (!workspaceListQuery.data) {
      return;
    }

    const records = workspaceListQuery.data;
    pruneWorkspaceConfigQueries(queryClient, records);
    startTransition(() => applyActiveWorkspaceFromRecords(records));
  }, [applyActiveWorkspaceFromRecords, queryClient, workspaceListQuery.data]);

  useEffect(() => {
    if (!workspaceLoadError) {
      return;
    }

    toast.error("Workspace load failed", {
      description: workspaceLoadError.message,
    });
  }, [workspaceLoadError]);

  const reorderWorkspaces = useCallback(
    async (workspaceIds: string[]): Promise<void> => {
      const switchVersion = workspaceSwitchVersionRef.current;
      const reorderVersion = ++workspaceReorderVersionRef.current;
      const previousRecords =
        queryClient.getQueryData<WorkspaceRecord[]>(workspaceQueryKeys.list()) ?? [];
      const optimisticRecords = orderWorkspaceRecords(previousRecords, workspaceIds);

      if (optimisticRecords) {
        writeWorkspaceListToQuery(queryClient, optimisticRecords);
      }

      try {
        const records = await hostClient.workspaceReorder(workspaceIds);

        if (
          workspaceSwitchVersionRef.current === switchVersion &&
          workspaceReorderVersionRef.current === reorderVersion
        ) {
          applyWorkspaceRecords(records);
        }
      } catch (error) {
        toast.error("Failed to reorder repositories", {
          description: errorMessage(error),
        });

        if (workspaceReorderVersionRef.current === reorderVersion) {
          const currentRecords =
            queryClient.getQueryData<WorkspaceRecord[]>(workspaceQueryKeys.list()) ?? [];
          applyWorkspaceRecords(restoreWorkspaceOrder(currentRecords, previousRecords));
        }

        throw error;
      }
    },
    [applyWorkspaceRecords, hostClient, queryClient],
  );

  const refreshWorkspaces = useCallback(async (): Promise<void> => {
    const catalog = await queryClient.fetchQuery(workspaceCatalogQueryOptions());
    applyWorkspaceRecords(catalog.openWorkspaces);
  }, [applyWorkspaceRecords, queryClient]);

  const commitWorkspaceProviderSetup = useCallback(
    async (input: WorkspaceProviderSetupCommit) => {
      const outcome = await hostClient.workspaceProviderSetupCommit(input);
      if (outcome.workspace) {
        applyWorkspaceRecord(outcome.workspace);
        try {
          await Promise.all([
            invalidateWorkspaceSettingsSnapshot(queryClient),
            queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.catalog() }),
            queryClient.invalidateQueries({
              queryKey: workspaceQueryKeys.repoConfig(outcome.workspace.workspaceId),
            }),
            queryClient.invalidateQueries({
              queryKey: repositoryGitProviderContextQueryKeys.repo(outcome.workspace),
            }),
          ]);
        } catch (cause) {
          toast.error("Workspace saved, but settings did not refresh", {
            description: errorMessage(cause),
          });
        }
      }
      return outcome;
    },
    [applyWorkspaceRecord, hostClient, queryClient],
  );

  const runLifecycleAction = useCallback(
    async (run: () => Promise<{ title: string; description: string }>): Promise<void> => {
      if (workspaceLifecycleInFlightRef.current) {
        throw new Error("A workspace action is already in progress. Wait for it to finish.");
      }
      workspaceLifecycleInFlightRef.current = true;
      workspaceSwitchVersionRef.current += 1;
      setIsSwitchingWorkspace(true);
      try {
        const success = await run();
        try {
          await invalidateWorkspaceSettingsSnapshot(queryClient);
        } catch (error) {
          toast.error("Workspace changed, but settings refresh failed", {
            description: errorMessage(error),
          });
        }
        toast.success(success.title, { description: success.description });
      } finally {
        workspaceLifecycleInFlightRef.current = false;
        setIsSwitchingWorkspace(false);
      }
    },
    [queryClient],
  );

  const closeWorkspace = useCallback(
    (input: WorkspaceLifecycleTargetInput): Promise<void> =>
      runLifecycleAction(async () => {
        const catalog = await hostClient.workspaceClose(input.workspaceId);
        applyLifecycleCatalog(catalog, { keepsLocalSelection: true });
        dropWorkspaceConfigQueries(queryClient, input.workspaceId);
        return {
          title: "Workspace closed",
          description: "Reopen it from Open a Repository when you need it again.",
        };
      }),
    [applyLifecycleCatalog, hostClient, queryClient, runLifecycleAction],
  );

  const removeWorkspace = useCallback(
    (input: WorkspaceRemovalInput): Promise<void> => {
      const remove = async (): Promise<{ title: string; description: string }> => {
        try {
          const result = await hostClient.workspaceRemove(input);
          applyLifecycleCatalog(result.catalog, { keepsLocalSelection: true });
          dropWorkspaceQueries(queryClient, input.workspaceId);
          const serverId = queryClient.getQueryData(runnersListQueryOptions().queryKey)?.serverId;
          if (serverId)
            connectionOf(queryClient).runnerSelection.removed(serverId, input.workspaceId);
          // Removal deletes a GitLab account that only this workspace linked.
          void invalidateGitlabQueries(queryClient);
          const removedWorktreeCount = result.removedWorktrees.length;
          return {
            title: "Workspace removed",
            description:
              removedWorktreeCount > 0
                ? `Removed ${removedWorktreeCount} task worktree(s). The repository and its branches remain.`
                : "The repository and its branches remain.",
          };
        } catch (error) {
          await refreshAfterRemovalFailure(queryClient);
          throw error;
        }
      };
      return runLifecycleAction(remove);
    },
    [applyLifecycleCatalog, hostClient, queryClient, runLifecycleAction],
  );

  const reopenWorkspace = useCallback(
    (input: WorkspaceLifecycleTargetInput & { runnerId?: string }): Promise<void> =>
      runLifecycleAction(async () => {
        const catalog = await hostClient.workspaceReopen(input.workspaceId);
        if (input.runnerId)
          connectionOf(queryClient).runnerSelection.select(input.workspaceId, input.runnerId);
        applyLifecycleCatalog(catalog, { keepsLocalSelection: false });
        const reopened = catalog.openWorkspaces.find(
          (workspace) => workspace.workspaceId === input.workspaceId,
        );
        return {
          title: "Workspace reopened",
          description: reopened?.workspaceName ?? input.workspaceId,
        };
      }),
    [applyLifecycleCatalog, hostClient, queryClient, runLifecycleAction],
  );

  const resolveWorkspacePath = useCallback(
    async (repoPath: string, runnerId?: string): Promise<WorkspacePathResolution> =>
      queryClient.fetchQuery(
        resolveWorkspacePathQueryOptions(
          await requireSelectedRunner(queryClient, undefined, undefined, runnerId),
          repoPath,
        ),
      ),
    [queryClient],
  );

  return {
    workspaces,
    closedWorkspaces,
    incompleteRemovals,
    hasLoadedWorkspaceList:
      workspaceListQuery.data !== undefined && workspaceCatalogQuery.data !== undefined,
    workspaceRecordsAreCurrent:
      workspaceListQuery.isSuccess &&
      workspaceCatalogQuery.isSuccess &&
      !workspaceListQuery.isFetching &&
      !workspaceCatalogQuery.isFetching,
    isLoadingWorkspaces: workspaceListQuery.isPending || workspaceCatalogQuery.isPending,
    workspaceLoadError,
    isSwitchingWorkspace,
    refreshWorkspaces,
    commitWorkspaceProviderSetup,
    selectWorkspace,
    closeWorkspace,
    removeWorkspace,
    reopenWorkspace,
    resolveWorkspacePath,
    reorderWorkspaces,
    applyWorkspaceRecords,
  };
}
