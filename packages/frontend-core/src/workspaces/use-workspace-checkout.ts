import { type RunnerChoice, useRunnerSelection } from "../queries/runners";
import type { WorkspaceRecord } from "@openducktor/contracts";
import { useMemo, useSyncExternalStore } from "react";
import { useClientConnection } from "../connection/client-connection-react";
import {
  type WorkspaceAccessRef,
  type WorkspaceCheckoutRef,
  readableCheckout,
  workspaceAccessRef,
} from "./workspace-runner";

type Workspace = Pick<WorkspaceRecord, "workspaceId" | "checkouts"> | null | undefined;

export const useWorkspaceCheckout = (workspace: Workspace, selected?: string | null) => {
  const choice = useRunnerSelection(workspace, null, selected);
  return useSelectedCheckout(workspace, choice);
};

/**
 * The checkout of a workspace, or null without a workspace or checkout. It gives the same object
 * while the workspace ID and the checkout object stay the same, so a consumer can use it as a
 * dependency.
 */
export const useSelectedCheckout = (
  workspace: Workspace,
  choice: RunnerChoice,
): WorkspaceCheckoutRef | null => readableCheckout(useSelectedWorkspaceAccess(workspace, choice));

export const useWorkspaceAccess = (workspace: Workspace, selected?: string | null) => {
  const choice = useRunnerSelection(workspace, null, selected);
  return useSelectedWorkspaceAccess(workspace, choice);
};

/**
 * The workspace on its ready runner, or null. Unlike `useSelectedCheckout`, it also gives No
 * project. It keeps its identity in the same way.
 */
export const useSelectedWorkspaceAccess = (
  workspace: Workspace,
  { runnerId, ready }: RunnerChoice,
): WorkspaceAccessRef | null => {
  const workspaceId = workspace?.workspaceId ?? null;
  const checkouts = workspace?.checkouts;
  return useMemo(
    () =>
      !workspaceId || !checkouts || !ready || !runnerId
        ? null
        : workspaceAccessRef({ workspaceId, checkouts }, runnerId),
    [checkouts, workspaceId, runnerId, ready],
  );
};

/**
 * The checkout that the trust question covers. An open launch dialog names its own checkout, so the
 * question comes before Start and not after the first worktree.
 */
export const useCheckoutToReview = (workspace: Workspace) => {
  const { runnerSelection } = useClientConnection();
  const readLaunch = () => runnerSelection.launching(workspace?.workspaceId);
  const launching = useSyncExternalStore(runnerSelection.subscribe, readLaunch, readLaunch);
  const choice = useRunnerSelection(workspace, null, launching);
  return {
    scope: useSelectedCheckout(workspace, choice),
    runner: choice.runner,
    launching: launching !== null,
  };
};
