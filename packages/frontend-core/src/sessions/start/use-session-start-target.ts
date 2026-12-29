import type { WorkspaceRecord } from "@openducktor/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { repoBranchesQueryOptions } from "../../queries/git";
import { skippedQueryOptions } from "../../queries/skipped-query";
import { repoTaskDataQueryOptions, taskQueryKeys, type RepoTaskData } from "../../queries/tasks";
import { type RunnerChoice, useRunnerSelection } from "../../queries/runners";
import { repoConfigQueryOptions, toRepoSettingsInput } from "../../queries/workspace";
import { onlineWorkspaceRunners, workspaceCheckoutRef } from "../../workspaces/workspace-runner";
import { useAgentModelFavorites } from "../model-selection/use-agent-model-favorites";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { supportsTaskTargetBranchSelection } from "@openducktor/workflows";

export type LaunchWorkspace = Pick<WorkspaceRecord, "workspaceId" | "checkouts">;

function launchCheckouts(workspace: LaunchWorkspace | null, choice: RunnerChoice) {
  if (!workspace) return [];
  const { workspaceId } = workspace;
  if (choice.locked) {
    return choice.ready && choice.runnerId ? [{ workspaceId, runnerId: choice.runnerId }] : [];
  }
  return onlineWorkspaceRunners(workspace, choice.options).map(({ runnerId }) => ({
    runnerId,
    workspaceId,
  }));
}

function useLaunchCheckouts(
  workspace: LaunchWorkspace | null,
  request: SessionStartModalIntent | null,
  runnerChoice: RunnerChoice,
) {
  const { runnerId, ready } = runnerChoice;
  const [form, setForm] = useState({ request, runnerId });
  const needsBranches = supportsTaskTargetBranchSelection(
    request?.role,
    request?.launchActionId,
    request?.taskWorkflow,
  );
  const checkouts = launchCheckouts(request ? workspace : null, runnerChoice);
  const configs = useQueries({
    queries: checkouts.map((ref) => repoConfigQueryOptions(ref.workspaceId, ref.runnerId)),
  });
  const branchLists = useQueries({
    queries: needsBranches ? checkouts.map(repoBranchesQueryOptions) : [],
  });

  // Keep the previous fields inert on an early click. Only the current selection can become active.
  const selected = checkouts.findIndex((ref) => ref.runnerId === runnerId);
  const previous = checkouts.findIndex((ref) => ref.runnerId === form.runnerId);
  const switching =
    request === form.request &&
    previous >= 0 &&
    selected !== previous &&
    ready &&
    (configs[selected]?.isPending || branchLists[selected]?.isPending);
  if (!switching && (form.request !== request || form.runnerId !== runnerId)) {
    setForm({ request, runnerId });
  }
  const index = switching ? previous : selected;
  return {
    config: configs[index],
    branches: branchLists[index],
    runnerId: switching ? form.runnerId : runnerId,
    switching,
  };
}

function useLaunchPlacement(
  workspace: LaunchWorkspace | null,
  request: SessionStartModalIntent | null,
) {
  // A dialog opened during another start follows its reservation through the task stream.
  const pendingTaskId = request?.placement?.pendingRunnerId ? request.taskId : null;
  const { data: currentTask } = useQuery({
    ...(workspace && pendingTaskId
      ? repoTaskDataQueryOptions({ workspaceId: workspace.workspaceId })
      : skippedQueryOptions<RepoTaskData>({
          queryKey: taskQueryKeys.skippedBoard,
          staleTime: Infinity,
        })),
    enabled: false,
    select: (data) => data.tasks.find((task) => task.id === pendingTaskId),
  });
  return currentTask ?? request?.placement;
}

export const useSessionStartTarget = (
  workspace: LaunchWorkspace | null,
  request: SessionStartModalIntent | null,
) => {
  // A pick stays in its dialog. A completed launch saves the runner for the workspace.
  const requestId = request?.requestId;
  const [pick, setPick] = useState<{
    requestId: string | undefined;
    runnerId: string | null;
  } | null>(null);
  const picked = request && pick?.requestId === requestId ? pick?.runnerId : null;
  const placement = useLaunchPlacement(workspace, request);
  const selection = useRunnerSelection(workspace, placement, picked);
  const choice = useMemo(
    () => ({
      ...selection,
      select: (runnerId: string | null) => setPick({ requestId, runnerId }),
    }),
    [selection, requestId],
  );
  const { host, runnerSelection } = useClientConnection();
  const launchWorkspaceId = request ? workspace?.workspaceId : undefined;
  useEffect(() => {
    if (launchWorkspaceId && choice.runnerId)
      return runnerSelection.openLaunch({
        workspaceId: launchWorkspaceId,
        runnerId: choice.runnerId,
      });
  }, [runnerSelection, launchWorkspaceId, choice.runnerId]);
  const { config, branches, switching, runnerId } = useLaunchCheckouts(workspace, request, choice);
  const { ready } = choice;
  const workspaceCheckout = useMemo(
    () => (workspace && ready && runnerId ? workspaceCheckoutRef(workspace, runnerId) : null),
    [workspace, ready, runnerId],
  );
  const active = request ? workspaceCheckout : null;
  const repoSettings = useMemo(
    () => (config?.data ? toRepoSettingsInput(config.data) : null),
    [config?.data],
  );
  const favoriteState = useAgentModelFavorites({
    runnerId,
    saveAgentModelFavorites: (edit) => host.client.workspaceUpdateAgentModelFavorites(edit),
  });
  const readError = active ? (config?.error ?? branches?.error) : null;
  const checkoutError = workspace ? (readError?.message ?? null) : "Select a workspace.";
  const checkoutPending = active !== null && (!config || config.isPending || !!branches?.isPending);
  return {
    runnerChoice: switching
      ? {
          ...choice,
          runnerId,
          runner: choice.options.find((item) => item.runnerId === runnerId),
          ready: false,
          isPending: true,
        }
      : choice,
    workspaceCheckout,
    repoSettings,
    branches: branches?.data ?? [],
    favoriteState,
    checkoutError,
    checkoutPending,
  };
};
