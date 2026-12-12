import type { TaskWorktreeRef } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import type { ReportedCheckoutValues } from "../../../ports/settings-config-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";

// The rule of the worktree folders of a runner. The runner resolves each worktree path of a
// workspace with its own checkout record and the paths of its machine. Runner operations take the
// workspace ID and the task ID, and the server gets a worktree path only in an operation result.

/** The worktree bases of this machine. */
export const createWorktreeBases = (paths: MachinePathsPort): WorktreeBasesPort => {
  const managedBase: WorktreeBasesPort["managedBase"] = ({ workspaceId, worktreeBasePath }) =>
    worktreeBasePath === null || worktreeBasePath === undefined
      ? paths.defaultWorktreeBasePath(workspaceId)
      : paths.resolveConfiguredPath(worktreeBasePath);
  return {
    managedBase,
    managedRoots: (checkout, canonicalRepoPath) => [
      managedBase(checkout),
      paths.defaultRepoWorktreeBasePath(canonicalRepoPath),
    ],
    taskWorktree: (worktreeBase, taskId) => paths.join(worktreeBase, taskId),
    workspaceSessionFolder: (worktreeBase) => paths.join(worktreeBase, "workspace-sessions"),
  };
};

/** A checkout of the runner store with the worktree bases that the runner reports for it. */
export const reportedCheckout = (
  bases: Pick<WorktreeBasesPort, "managedBase">,
  workspaceId: string,
  checkout: { readonly repoPath: string; readonly worktreeBasePath: string | null },
): ReportedCheckoutValues => ({
  repoPath: checkout.repoPath,
  worktreeBasePath: checkout.worktreeBasePath,
  defaultWorktreeBasePath: bases.managedBase({ workspaceId, worktreeBasePath: null }),
  effectiveWorktreeBasePath: bases.managedBase({ workspaceId, ...checkout }),
});

/** The checkouts of the runner store, by workspace ID, with the worktree bases of the runner. */
export const reportedCheckouts = (
  bases: Pick<WorktreeBasesPort, "managedBase">,
  checkouts: Iterable<
    readonly [string, { readonly repoPath: string; readonly worktreeBasePath: string | null }]
  >,
): Map<string, ReportedCheckoutValues> =>
  new Map(
    Array.from(checkouts, ([workspaceId, checkout]) => [
      workspaceId,
      reportedCheckout(bases, workspaceId, checkout),
    ]),
  );

/**
 * Fails when the task ID names more than one folder, which would put the task worktree outside
 * its base. A command that reads or removes the task worktree checks it first.
 */
const requireTaskWorktreeName = (taskId: string) =>
  taskId && taskId !== "." && taskId !== ".." && !/[\\/:\0]/.test(taskId)
    ? Effect.void
    : Effect.fail(
        new HostValidationError({
          field: "taskId",
          message: "Task ID must name one worktree directory. Select a task and retry.",
        }),
      );

/**
 * The managed worktree base as Git reports worktree paths. Git stores the real path of each
 * worktree, so a base under a symbolic link resolves before a comparison. A missing base stays.
 */
const canonicalWorktreeBase = (
  machine: {
    git: Pick<MachineGitPort, "canonicalizePath">;
    filesystem: Pick<FilesystemPort, "exists">;
  },
  worktreeBase: string,
) =>
  Effect.gen(function* () {
    return (yield* machine.filesystem.exists(worktreeBase))
      ? yield* machine.git.canonicalizePath(worktreeBase)
      : worktreeBase;
  });

/** The ports that resolve the worktree locations of the workspaces of this runner. */
export type WorktreeLocationPorts = {
  /** The checkout records of this runner. */
  checkouts: Pick<RunnerWorkspaceCheckoutsPort, "read">;
  bases: WorktreeBasesPort;
  git: Pick<MachineGitPort, "canonicalizePath">;
  filesystem: Pick<FilesystemPort, "exists">;
};

/**
 * The worktree locations of the workspaces of this runner. A workspace without a checkout record
 * uses the default worktree base, the same as a checkout without an override.
 */
export const createWorktreeLocations = ({
  checkouts,
  bases,
  git,
  filesystem,
}: WorktreeLocationPorts) => {
  /** The checkout record of a workspace, or null, and its managed worktree base. */
  const locate = (workspaceId: string) =>
    checkouts.read(workspaceId).pipe(
      Effect.map((checkout) => ({
        checkout,
        worktreeBase: bases.managedBase({
          workspaceId,
          worktreeBasePath: checkout?.worktreeBasePath,
        }),
      })),
    );
  const managedBase = (workspaceId: string) =>
    locate(workspaceId).pipe(Effect.map(({ worktreeBase }) => worktreeBase));
  /** The checkout record, the managed worktree base, and the task worktree in it. */
  const taskWorktree = (workspaceId: string, taskId: string) =>
    locate(workspaceId).pipe(
      Effect.map(({ checkout, worktreeBase }) => ({
        checkout,
        worktreeBase,
        worktreePath: bases.taskWorktree(worktreeBase, taskId),
      })),
    );
  /** The managed worktree base as Git reports worktree paths. */
  const canonicalBase = (workspaceId: string) =>
    managedBase(workspaceId).pipe(
      Effect.flatMap((worktreeBase) => canonicalWorktreeBase({ git, filesystem }, worktreeBase)),
    );
  /** The task worktree in the canonical form of a managed worktree base. */
  const canonicalTaskWorktreeOf = (worktreeBase: string, taskId: string) =>
    canonicalWorktreeBase({ git, filesystem }, worktreeBase).pipe(
      Effect.map((base) => bases.taskWorktree(base, taskId)),
    );
  return {
    bases,
    managedBase,
    taskWorktree,
    /** The task worktree of each task. It reads the checkout record of each workspace once. */
    taskWorktrees: (tasks: readonly TaskWorktreeRef[]) =>
      Effect.forEach(
        Map.groupBy(tasks, ({ workspaceId }) => workspaceId),
        ([workspaceId, workspaceTasks]) =>
          managedBase(workspaceId).pipe(
            Effect.map((worktreeBase) =>
              workspaceTasks.map(({ taskId }) => ({
                workspaceId,
                taskId,
                worktreePath: bases.taskWorktree(worktreeBase, taskId),
              })),
            ),
          ),
      ).pipe(Effect.map((worktrees) => worktrees.flat())),
    /** The task worktree of a command that reads or removes it. */
    requireTaskWorktree: (workspaceId: string, taskId: string) =>
      requireTaskWorktreeName(taskId).pipe(Effect.andThen(taskWorktree(workspaceId, taskId))),
    canonicalBase,
    /** The folder of the Workspace Session worktrees of a workspace. */
    workspaceSessionFolder: (workspaceId: string) =>
      managedBase(workspaceId).pipe(Effect.map(bases.workspaceSessionFolder)),
    /** The task worktree in the canonical worktree base, as Git reports worktree paths. */
    canonicalTaskWorktree: (workspaceId: string, taskId: string) =>
      managedBase(workspaceId).pipe(
        Effect.flatMap((worktreeBase) => canonicalTaskWorktreeOf(worktreeBase, taskId)),
      ),
    /** The task worktree in the canonical form of a managed worktree base that a caller read. */
    canonicalTaskWorktreeOf,
  };
};

export type WorktreeLocations = ReturnType<typeof createWorktreeLocations>;
