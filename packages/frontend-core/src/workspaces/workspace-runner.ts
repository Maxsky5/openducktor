import type { RunnerId, RunnerWorkspaceRef, WorkspaceRecord } from "@openducktor/contracts";

type WorkspaceCheckoutOwner = Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkout">;

/** The text of a workspace that has no checkout: what is missing and how to fix it. */
export const workspaceCheckoutMissingMessage = (workspaceName: string): string =>
  `Workspace "${workspaceName}" has no repository folder on this computer. Open the repository again in Settings.`;

/** A runner command needs the checkout of a workspace, but the host forgot it. */
export class WorkspaceCheckoutMissingError extends Error {
  constructor(workspaceName: string) {
    super(workspaceCheckoutMissingMessage(workspaceName));
    this.name = "WorkspaceCheckoutMissingError";
  }
}

/** A workspace, or another owner of a checkout, as far as its runner goes. */
type RunnerCheckoutOwner = { checkout: { runnerId: RunnerId } | null };

/**
 * The runner of a task: the runner that the task names, else the runner of the checkout of its
 * workspace. Null when neither has one.
 */
export const taskRunnerId = (
  task: { runnerId: RunnerId | null } | null | undefined,
  workspace: RunnerCheckoutOwner | null | undefined,
): RunnerId | null => task?.runnerId ?? workspace?.checkout?.runnerId ?? null;

/** The checkout of a workspace on a runner, with its local repository folder on that runner. */
export type WorkspaceCheckoutRef = RunnerWorkspaceRef & { repoPath: string };

/** The checkout of a workspace for Git reads, or null when the workspace has no checkout. */
export const workspaceCheckoutRef = (workspace: {
  workspaceId: string;
  checkout: { runnerId: RunnerId; repoPath: string } | null;
}): WorkspaceCheckoutRef | null =>
  workspace.checkout
    ? {
        runnerId: workspace.checkout.runnerId,
        workspaceId: workspace.workspaceId,
        repoPath: workspace.checkout.repoPath,
      }
    : null;

/** The checkout of a workspace for a runner command. */
export const requireWorkspaceCheckoutRef = (
  workspace: WorkspaceCheckoutOwner,
): WorkspaceCheckoutRef => {
  const ref = workspaceCheckoutRef(workspace);
  if (!ref) {
    throw new WorkspaceCheckoutMissingError(workspace.workspaceName);
  }
  return ref;
};
