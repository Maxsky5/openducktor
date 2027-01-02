import {
  checkoutForRunner,
  runnerSupportsWorkspace,
  type RunnerWorkspaceRef,
  type WorkspaceRecord,
  type RunnerSummary,
} from "@openducktor/contracts";
import { hasRepository } from "./workspace-functions";

type WorkspaceCheckoutOwner = Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkouts">;

/** The text of a workspace that has no checkout: what is missing and how to fix it. */
export const workspaceCheckoutMissingMessage = (workspaceName: string): string =>
  `Workspace "${workspaceName}" needs a repository folder. Choose a computer under Runners and set up this repository.`;

/** The setup message of a repository workspace without a checkout, or null. */
export const missingCheckoutMessage = (workspace: WorkspaceCheckoutOwner): string | null =>
  hasRepository(workspace) && workspace.checkouts.length === 0
    ? workspaceCheckoutMissingMessage(workspace.workspaceName)
    : null;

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
    .filter(hasRepository)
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

/** The runners that can still get a folder of this workspace. A revoked runner cannot. No project gets none. */
export const linkableRunners = <Runner extends RunnerSummary>(
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  runners: readonly Runner[],
): Runner[] =>
  runners.filter(
    ({ runnerId, status }) =>
      hasRepository(workspace) &&
      status !== "revoked" &&
      !workspace.checkouts.some((row) => row.runnerId === runnerId),
  );

/** The runners of a workspace, also the ones that cannot work now. Each runner serves No project. */
export const workspaceRunnerIds = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  runners: readonly RunnerSummary[],
): string[] =>
  (hasRepository(workspace) ? workspace.checkouts : runners).map(({ runnerId }) => runnerId);

/** The runners that can work for the workspace now. */
export const onlineWorkspaceRunners = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  runners: readonly RunnerSummary[],
) =>
  hasRepository(workspace)
    ? workspace.checkouts.flatMap(({ runnerId, checkout }) => {
        const runner = runners.find((row) => row.runnerId === runnerId);
        return checkout && runner?.status === "online"
          ? [{ runnerId, instanceId: runner.instanceId }]
          : [];
      })
    : runners.flatMap((runner) =>
        runner.status === "online" && runnerSupportsWorkspace(runner, workspace.workspaceId)
          ? [{ runnerId: runner.runnerId, instanceId: runner.instanceId }]
          : [],
      );

export type WorkspaceCheckoutRef = RunnerWorkspaceRef & {
  repoPath: string;
  gitChatOwner?: import("@openducktor/contracts").GitChatOwner;
};

/** No project on a runner that can work now. `isReady` tells it from an offline runner. */
type NoProjectRunnerRef = RunnerWorkspaceRef & { repoPath: null; isReady: true };

/**
 * A workspace on a runner that can work now. Sessions, catalogs, and the composer need only this.
 * Git work needs the stricter `WorkspaceCheckoutRef`. `repoPath` is null for No project.
 */
export type WorkspaceAccessRef = WorkspaceCheckoutRef | NoProjectRunnerRef;

/**
 * The workspace on the runner of a view. The server knows no folder on an offline runner, so
 * `repoPath` is null there. The view then reads nothing and shows the last known data.
 */
export type WorkspaceRunnerRef =
  | WorkspaceAccessRef
  | (RunnerWorkspaceRef & { repoPath: null; isReady?: never });

/** The workspace that a view can read now, or null. */
export const readableWorkspace = (ref: WorkspaceRunnerRef | null): WorkspaceAccessRef | null =>
  ref === null || (ref.repoPath === null && !ref.isReady) ? null : ref;

/** The checkout that a view can read now, or null. No project has none. */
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

/** The workspace on a runner that the caller knows as ready. No project needs no checkout there. */
export const workspaceAccessRef = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  runnerId: string,
): WorkspaceAccessRef | null =>
  hasRepository(workspace)
    ? workspaceCheckoutRef(workspace, runnerId)
    : { runnerId, workspaceId: workspace.workspaceId, repoPath: null, isReady: true };

/**
 * The open folder that a runner reads its models in: of the active workspace, else of the first one.
 */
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
