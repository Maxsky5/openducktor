import type {
  GitTargetBranch,
  RepoConfig,
  WorkspaceSessionExecutionTarget,
  WorkspaceSessionRefInput,
  WorkspaceSessionWorktreeInput,
} from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import { updateStartup, type StartupStepUpdate } from "../agent-sessions/session-startup-progress";
import { buildWorktreeSetupPlanSteps } from "../agent-sessions/worktree-setup-plan";
import { requireCheckout } from "../../domain/workspace-checkout";
import { canonicalTargetBranch, targetBranchRef } from "../../domain/task/task-branch-policy";
import { type HostError, HostInvariantError } from "../../effect/host-errors";
import type { CheckoutReadPort } from "../../ports/checkout-read-port";
import type { SessionWorktreeRemovalPort } from "../../ports/session-worktree-removal-port";
import type { GitPort, GitPortError } from "../../ports/git-port";
import type { BranchRefNames, WorktreeStartPort } from "../../ports/worktree-start-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { WorktreeFilePort } from "../../ports/worktree-file-port";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import {
  formatRepositoryLabel,
  resolveRunnerLabel,
  worktreeTargetFetchFailure,
} from "../git/worktree-target-errors";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import {
  type ExistingWorktreeDependencies,
  readExistingWorktreeTarget,
} from "./workspace-session-existing-worktree";
import { invalidTargetField, planNewBranch } from "./workspace-session-target-planning";

export type WorkspaceSessionTargetDependencies = WorkspaceSessionTargetValidationDependencies & {
  /** Removes the worktree of a session on the runner of the checkout, in one operation. */
  sessionWorktrees: SessionWorktreeRemovalPort;
  git: GitPort;
  /** The path checks of the server: they read the disk of the runner. */
  filesystem: Pick<FilesystemPort, "exists">;
  worktreeFiles: WorktreeFilePort;
  /** Restores a removed worktree and rolls it back, each in one runner operation. */
  worktreeStart: Pick<WorktreeStartPort, "restoreWorkspace" | "rollbackRestoredWorkspace">;
  /** Resolves the runner display name for target fetch and branch errors. */
  runners?: Pick<RunnerRegistryPort, "list"> | undefined;
};

/** The check of a saved target, which the runner of the checkout runs in one operation. */
export type WorkspaceSessionTargetValidationDependencies = {
  checkoutReads: Pick<CheckoutReadPort, "validateSessionTarget">;
};

export type WorkspaceSessionTargetCreationDependencies = ExistingWorktreeDependencies & {
  worktreeFiles: Pick<WorktreeFilePort, "resolveWorktreeRemovalPath">;
  lifecycle: Pick<
    TaskSessionLifecycleCoordinator,
    "acquireWorktreeRead" | "acquireWorktreeLifecycle"
  >;
  /** Reads the target and prepares a new worktree, each phase in one runner operation. */
  worktreeStart: Pick<
    WorktreeStartPort,
    | "inspectWorkspaceRepository"
    | "inspectWorkspaceWorktree"
    | "prepareWorkspace"
    | "rollbackWorkspace"
  >;
  /** Resolves the runner display name for target fetch and branch errors. */
  runners?: Pick<RunnerRegistryPort, "list"> | undefined;
};

/** Where a new chat works: the repository checkout, a new worktree, or an existing worktree. */
export type WorkspaceSessionDestination =
  | { location: "local_repo_root" }
  | { location: "local_worktree"; worktree: WorkspaceSessionWorktreeInput }
  | { location: "existing_worktree"; existingWorktree: { workingDirectory: string } };

const planSimpleCheckout = (
  label: string,
  directory: string,
  tailSteps: readonly StartupStepUpdate[],
) =>
  tailSteps.length > 0
    ? updateStartup((progress) =>
        progress.plan([
          { id: "checkout", label, state: "pending", details: [directory] },
          ...tailSteps,
        ]),
      )
    : Effect.void;

export type WorkspaceSessionTargetBranchNaming = {
  step: { id: string; label: string };
  /** Names the branch. `branchRefs` gives the branch refs that the name must avoid. */
  resolve: (
    branchRefs: Effect.Effect<BranchRefNames, GitPortError>,
  ) => Effect.Effect<{ branch: string; title: string | null }, HostError>;
};

export const withWorkspaceSessionTarget = <A, E>(
  dependencies: WorkspaceSessionTargetCreationDependencies,
  input: {
    owner: WorkspaceSessionRefInput;
    destination: WorkspaceSessionDestination;
    repoConfig: Pick<
      RepoConfig,
      "workspaceId" | "checkouts" | "branchPrefix" | "worktreeCopyPaths" | "actions" | "environment"
    > & { workspaceName?: string | undefined };
    targetBranch: GitTargetBranch;
    runnerId?: string | undefined;
    startPoint?: string;
    rollbackMode?: "all_owned";
    branchNaming?: WorkspaceSessionTargetBranchNaming;
    tailSteps?: readonly StartupStepUpdate[];
  },
  use: (
    target: WorkspaceSessionExecutionTarget,
    retainTarget: () => void,
    generatedTitle: string | null,
  ) => Effect.Effect<A, E>,
): Effect.Effect<A, E | HostError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { git, worktreeFiles, worktreeStart } = dependencies;
      const { repoConfig, destination } = input;
      const tailSteps = input.tailSteps ?? [];
      const checkout = yield* requireCheckout(repoConfig);
      // The existing worktree check reads the repository checkout itself.
      if (destination.location === "existing_worktree") {
        const repoPath = yield* git.canonicalizePath(checkout.repoPath);
        const { workingDirectory } = destination.existingWorktree;
        yield* planSimpleCheckout("Reuse existing worktree", workingDirectory, tailSteps);
        yield* dependencies.lifecycle.acquireWorktreeLifecycle([
          yield* worktreeFiles.resolveWorktreeRemovalPath(workingDirectory),
        ]);
        const target = yield* readExistingWorktreeTarget(dependencies, repoPath, workingDirectory);
        yield* updateStartup((progress) =>
          progress.step({
            id: "checkout",
            label: "Reuse existing worktree",
            state: "completed",
            details: [target.workingDirectory],
            resources: [{ kind: "worktree", value: target.workingDirectory, state: "reused" }],
          }),
        );
        return yield* restore(use(target, () => {}, null));
      }
      const worktree = destination.location === "local_worktree" ? destination.worktree : null;
      const createBranch = worktree?.mode === "from_name";
      const hasPinnedStartPoint = input.startPoint !== undefined;
      const startPoint =
        createBranch && !hasPinnedStartPoint ? targetBranchRef(input.targetBranch) : null;
      const fetchRemote =
        createBranch && !hasPinnedStartPoint ? input.targetBranch.remote?.trim() || null : null;
      const newWorktree =
        worktree === null
          ? null
          : {
              startPoint,
              fetchRemote,
              dirName: createBranch && worktree.name === "" ? null : worktree.name,
              sessionId: input.owner.sessionId,
            };
      // The runner reads the repository, the start point, and the folder of a new worktree in one
      // operation. It resolves the folder in the managed worktree base of the workspace.
      const inspection = yield* worktreeStart.inspectWorkspaceRepository({
        workspaceId: repoConfig.workspaceId,
        repoPath: checkout.repoPath,
        newWorktree,
      });
      const { repoPath } = inspection;
      if (!inspection.isGitRepository) {
        return yield* invalidTargetField(
          "repoPath",
          `Workspace is not a Git repository: ${repoPath}`,
        );
      }
      if (worktree === null || newWorktree === null) {
        yield* planSimpleCheckout("Use current checkout", repoPath, tailSteps);
        yield* updateStartup((progress) =>
          progress.step({
            id: "checkout",
            label: "Use current checkout",
            state: "completed",
            details: [repoPath],
          }),
        );
        return yield* restore(
          use({ kind: "local_repo_root", workingDirectory: repoPath }, () => {}, null),
        );
      }
      if (inspection.fetchFailure) {
        const runner = yield* resolveRunnerLabel(dependencies.runners, input.runnerId);
        const repository = formatRepositoryLabel(repoPath, repoConfig.workspaceName);
        return yield* Effect.fail(
          worktreeTargetFetchFailure(
            {
              runner,
              repository,
              repoPath,
              target: canonicalTargetBranch(input.targetBranch),
              remote: fetchRemote,
            },
            inspection.fetchFailure,
          ),
        );
      }
      const newBranch = createBranch
        ? hasPinnedStartPoint
          ? {
              startPoint: input.startPoint!,
              upstreamRemote: input.targetBranch.remote?.trim() || null,
            }
          : yield* Effect.gen(function* () {
              const runner = yield* resolveRunnerLabel(dependencies.runners, input.runnerId);
              const repository = formatRepositoryLabel(repoPath, repoConfig.workspaceName);
              return yield* planNewBranch(
                inspection.startPointExists === true,
                input.targetBranch,
                {
                  runner,
                  repository,
                  repoPath,
                },
              );
            })
        : null;
      if (inspection.worktree === null)
        return yield* Effect.die(
          new HostInvariantError({
            invariant: "workspace_session_worktree_inspection",
            message: "The runner did not read the folder of the new worktree.",
          }),
        );
      const { dirName, workingDirectory, gatePath } = inspection.worktree;
      // A restore of this directory holds its guard. Check the directory after it finishes.
      yield* dependencies.lifecycle.acquireWorktreeRead(gatePath);
      const upstreamRemote = newBranch?.upstreamRemote;
      const plannedBranch =
        createBranch && input.branchNaming
          ? null
          : (worktree.branchName ?? `${repoConfig.branchPrefix}/${dirName}`);
      // The runner checks the folder and the planned branch, and reads the branch refs of the
      // naming, in one operation.
      const worktreeRead = yield* worktreeStart.inspectWorkspaceWorktree({
        repoPath,
        workingDirectory,
        plannedBranch: plannedBranch === null ? null : { branch: plannedBranch, createBranch },
        readBranchRefs: plannedBranch === null,
      });
      if (worktreeRead.exists) {
        return yield* invalidTargetField(
          "worktree.name",
          `Worktree directory already exists: ${workingDirectory}. Choose another name.`,
        );
      }
      yield* updateStartup((progress) =>
        progress.plan([
          ...buildWorktreeSetupPlanSteps({
            label: "Create workspace worktree",
            worktreePath: workingDirectory,
            branch: plannedBranch,
            namingStep:
              createBranch && input.branchNaming
                ? { ...input.branchNaming.step, state: "pending" }
                : null,
            upstreamRemote,
            repoConfig,
          }),
          ...tailSteps,
        ]),
      );
      let branch = plannedBranch ?? "";
      let generatedTitle: string | null = null;
      if (createBranch && input.branchNaming) {
        const named = yield* restore(
          input.branchNaming.resolve(
            worktreeRead.branchRefs === null
              ? Effect.die(
                  new HostInvariantError({
                    invariant: "workspace_session_branch_refs",
                    message: "The runner did not read the branch refs of the branch naming.",
                  }),
                )
              : Effect.fromResult(worktreeRead.branchRefs),
          ),
        );
        branch = named.branch;
        generatedTitle = named.title;
      }
      let retained = false;
      const retainTarget = () => {
        retained = true;
      };
      const cleanup = input.rollbackMode === "all_owned" ? "all_owned" : "until_failure";
      // The runner checks a named branch, creates the worktree, its upstream, and its copies,
      // reads its canonical folder, and runs the worktree actions in one operation. It rolls back
      // its own failure. An interruption cancels the operation, which also rolls back.
      const prepared = yield* restore(
        worktreeStart.prepareWorkspace({
          workspaceId: input.owner.workspaceId,
          sessionId: input.owner.sessionId,
          repoPath,
          workingDirectory,
          branch,
          createBranch,
          startPoint: input.startPoint ?? newBranch?.startPoint ?? null,
          upstreamRemote: upstreamRemote ?? null,
          copyPaths: repoConfig.worktreeCopyPaths,
          checkBranch: plannedBranch === null,
          actions: repoConfig.actions,
          ...(Object.keys(repoConfig.environment).length && {
            environment: repoConfig.environment,
          }),
          cleanup,
        }),
      );
      const result = yield* Effect.exit(
        use(
          {
            kind: "local_worktree",
            workingDirectory: prepared.canonicalPath,
            branchName: branch,
            worktreeState: "present",
          },
          retainTarget,
          generatedTitle,
        ),
      );
      if (Exit.isSuccess(result)) return result.value;
      if (retained) return yield* Effect.failCause(result.cause);
      // The runner stops the action terminals and removes the worktree in one operation.
      yield* worktreeStart.rollbackWorkspace({
        workspaceId: input.owner.workspaceId,
        repoPath,
        workingDirectory,
        branch,
        createBranch,
        ownedTrackingRef: prepared.ownedTrackingRef,
        terminalIds: prepared.terminalIds,
        cleanup,
        startFailure: Cause.pretty(result.cause),
      });
      return yield* Effect.failCause(result.cause);
    }),
  ).pipe(Effect.scoped);
