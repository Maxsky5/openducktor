import type { WorkspaceRecord } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useHostClient } from "../../connection/client-connection-react";
import { repoBranchesQueryOptions } from "../../queries/git";
import { useRunnerSelection } from "../../queries/runners";
import { repoConfigQueryOptionsOrSkip, toRepoSettingsInput } from "../../queries/workspace";
import { workspaceCheckoutRef } from "../../workspaces/workspace-runner";
import { useAgentModelFavorites } from "../model-selection/use-agent-model-favorites";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { supportsTaskTargetBranchSelection } from "@openducktor/workflows";

export type LaunchWorkspace = Pick<WorkspaceRecord, "workspaceId" | "checkouts">;

export const useSessionStartTarget = (
  workspace: LaunchWorkspace | null,
  request: SessionStartModalIntent | null,
) => {
  const runnerChoice = useRunnerSelection(workspace, request?.placement);
  const { runnerId, ready } = runnerChoice;
  const workspaceCheckout = useMemo(
    () => (workspace && ready && runnerId ? workspaceCheckoutRef(workspace, runnerId) : null),
    [workspace, ready, runnerId],
  );
  const active = request ? workspaceCheckout : null;
  const target =
    active &&
    supportsTaskTargetBranchSelection(request?.role, request?.launchActionId, request?.taskWorkflow)
      ? active
      : null;
  const branches = useQuery(repoBranchesQueryOptions(target));
  const config = useQuery(repoConfigQueryOptionsOrSkip(active?.workspaceId ?? null, runnerId));
  const repoSettings = useMemo(
    () => (config.data ? toRepoSettingsInput(config.data) : null),
    [config.data],
  );
  const host = useHostClient();
  const favoriteState = useAgentModelFavorites({
    runnerId,
    saveAgentModelFavorites: (edit) => host.workspaceUpdateAgentModelFavorites(edit),
  });
  const checkoutError = !workspace
    ? "Select a workspace."
    : !active
      ? null
      : (config.error?.message ??
        branches.error?.message ??
        (config.isPending || (target && branches.isPending) ? "Loading checkout settings…" : null));
  return {
    runnerChoice,
    workspaceCheckout,
    repoSettings,
    branches: branches.data ?? [],
    favoriteState,
    checkoutError,
  };
};
