import type { RunnerWorkspaceRef } from "@openducktor/contracts";

/** The checkout of a workspace on one runner. It groups live sessions and names their stream. */
export const runnerWorkspaceScopeOf = ({
  runnerId,
  workspaceId,
}: RunnerWorkspaceRef): RunnerWorkspaceRef => ({ runnerId, workspaceId });

export const isInRunnerWorkspace = (
  value: RunnerWorkspaceRef,
  scope: RunnerWorkspaceRef,
): boolean => value.runnerId === scope.runnerId && value.workspaceId === scope.workspaceId;
