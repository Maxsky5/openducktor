import {
  checkoutForRunner,
  type RunnerWorkspaceRef,
  type WorkspaceRecord,
  type RunnerSummary,
} from "@openducktor/contracts";

type WorkspaceCheckoutOwner = Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkouts">;

/** The text of a workspace that has no checkout: what is missing and how to fix it. */
export const workspaceCheckoutMissingMessage = (workspaceName: string): string =>
  `Workspace "${workspaceName}" needs a repository folder. Choose a computer under Runners and set up this repository.`;

/** A runner command needs the checkout of a workspace, but the host forgot it. */
export class WorkspaceCheckoutMissingError extends Error {
  constructor(workspaceName: string) {
    super(workspaceCheckoutMissingMessage(workspaceName));
    this.name = "WorkspaceCheckoutMissingError";
  }
}

/** An offline folder still belongs to this runner. Only an unlinked repository can be added. */
export function repositoriesForRunner(workspaces: readonly WorkspaceRecord[], runnerId: string) {
  return workspaces
    .map((workspace) => {
      const binding = workspace.checkouts.find((row) => row.runnerId === runnerId);
      return {
        workspace,
        linked: !!binding,
        folder: binding?.checkout ? { ...binding.checkout, runnerId } : null,
      };
    })
    .sort((a, b) => Number(b.linked) - Number(a.linked));
}

/** The runners that can still get a folder of this workspace. A revoked runner cannot. */
export const linkableRunners = <Runner extends RunnerSummary>(
  { checkouts }: Pick<WorkspaceRecord, "checkouts">,
  runners: readonly Runner[],
): Runner[] =>
  runners.filter(
    ({ runnerId, status }) =>
      status !== "revoked" && !checkouts.some((row) => row.runnerId === runnerId),
  );

export const onlineWorkspaceRunners = (
  workspace: Pick<WorkspaceRecord, "checkouts">,
  runners: readonly RunnerSummary[],
) =>
  workspace.checkouts.flatMap(({ runnerId, checkout }) => {
    const runner = runners.find((row) => row.runnerId === runnerId);
    return checkout && runner?.status === "online"
      ? [{ runnerId, instanceId: runner.instanceId }]
      : [];
  });

export type WorkspaceCheckoutRef = RunnerWorkspaceRef & {
  repoPath: string;
  gitChatOwner?: import("@openducktor/contracts").GitChatOwner;
};

/**
 * The workspace on the runner of a view. The server knows no folder on an offline runner, so
 * `repoPath` is null there. The view then reads nothing and shows the last known data.
 */
export type WorkspaceRunnerRef = WorkspaceCheckoutRef | (RunnerWorkspaceRef & { repoPath: null });

/** The checkout that a view can read now, or null. */
export const readableCheckout = (ref: WorkspaceRunnerRef | null): WorkspaceCheckoutRef | null =>
  ref === null || ref.repoPath === null ? null : ref;

export const workspaceCheckoutRef = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  runnerId?: string | null,
): WorkspaceCheckoutRef | null => {
  const checkout = checkoutForRunner(workspace, runnerId);
  return checkout
    ? {
        runnerId: checkout.runnerId,
        workspaceId: workspace.workspaceId,
        repoPath: checkout.repoPath,
      }
    : null;
};

/** Match the server's order for runner favorites. Use one open folder per runner. */
export function catalogCheckout(
  runnerId: string,
  workspaces: readonly WorkspaceCheckoutOwner[],
  activeWorkspace: WorkspaceCheckoutOwner | null,
): WorkspaceCheckoutRef | null {
  const active = activeWorkspace && workspaceCheckoutRef(activeWorkspace, runnerId);
  if (active) return active;
  for (const workspace of workspaces) {
    const checkout = workspaceCheckoutRef(workspace, runnerId);
    if (checkout) return checkout;
  }
  return null;
}

export const requireWorkspaceCheckoutRef = (
  workspace: WorkspaceCheckoutOwner,
  runnerId?: string | null,
): WorkspaceCheckoutRef => {
  const ref = workspaceCheckoutRef(workspace, runnerId);
  if (!ref) throw new WorkspaceCheckoutMissingError(workspace.workspaceName);
  return ref;
};

export function workspaceCheckoutDetail({ checkouts }: Pick<WorkspaceRecord, "checkouts">) {
  if (checkouts.length > 1) return `${checkouts.length} runners`;
  return checkouts[0]?.checkout?.repoPath;
}

export function workspaceCheckoutPaths(workspace: Pick<WorkspaceRecord, "checkouts">) {
  return workspace.checkouts.flatMap((item) => (item.checkout ? [item.checkout.repoPath] : []));
}
