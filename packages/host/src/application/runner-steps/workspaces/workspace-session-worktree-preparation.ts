import type { RepoActions } from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import {
  type HostError,
  HostOperationError,
  HostValidationError,
} from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort, OwnedTrackingRef } from "../../../ports/git-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import type {
  WorkspaceWorktreeSetup,
  RestoredWorktreeSetup,
  WorkspaceWorktreeCleanup,
} from "../../../ports/worktree-start-port";
import type { WorktreeActionRun, WorktreeActionRunner } from "../../actions/worktree-action-runner";
import { startupStep, updateStartupSteps } from "../../agent-sessions/session-startup-progress";
import { copyWorktreeConfiguredFiles } from "../../agent-sessions/worktree-setup-plan";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";
import {
  requireRemoteUpstreamFetchMapping,
  verifyRemoteFetchCoverage,
} from "../../git/worktree-target-errors";
import { validateWorkspaceSessionTarget } from "../../git/workspace-session-target-check";
import {
  invalidTargetField,
  validateWorktreeBranch,
} from "../../workspaces/workspace-session-target-planning";
import {
  removeSessionWorktreeOnMachine,
  type SessionWorktreeRemovalMachinePorts,
} from "./workspace-session-worktree-removal";
import {
  runWorkspaceSessionWorktreeActions,
  stopWorktreeActionTerminals,
} from "./workspace-session-worktree-actions";

/** The machine ports of a Workspace Session worktree preparation and its rollback. */
type WorkspaceWorktreePreparationPorts = {
  git: MachineGitPort;
  remoteFetch: RunnerRemoteFetchService;
  filesystem: Pick<FilesystemPort, "exists">;
  worktreeFiles: Pick<MachineWorktreeFilePort, "copyConfiguredPaths" | "ensureDirectory"> &
    SessionWorktreeRemovalMachinePorts["worktreeFiles"];
  worktreeActions: WorktreeActionRunner;
};

/** A new Workspace Session worktree to roll back, as its preparation set it up. */
type WorkspaceWorktreeRollbackInput = Pick<
  WorkspaceWorktreeSetup,
  "ownedTrackingRef" | "terminalIds"
> & {
  repoPath: string;
  namespace: string;
  workingDirectory: string;
  branch: string;
  createBranch: boolean;
  cleanup: WorkspaceWorktreeCleanup;
  /** The failure of the start, which the error of a failed cleanup tells first. */
  startFailure: string;
};

/**
 * Stops the action terminals of a new Workspace Session worktree, then removes the worktree, its
 * folder, its new branch, and its upstream ref. The startup shows it as the cleanup step.
 */
export const rollbackWorkspaceWorktree = (
  { git, filesystem, worktreeFiles, worktreeActions }: WorkspaceWorktreePreparationPorts,
  input: WorkspaceWorktreeRollbackInput,
): Effect.Effect<void, HostError> =>
  Effect.gen(function* () {
    const { repoPath, namespace, workingDirectory, branch, startFailure } = input;
    yield* updateStartupSteps((steps) => {
      steps.phase("settling");
      steps.step({
        id: "cleanup",
        label: "Remove new worktree",
        state: "running",
        resources: [
          { kind: "worktree", value: workingDirectory, state: "retained" },
          { kind: "branch", value: branch, state: "retained" },
        ],
      });
    });
    const stopTerminals = worktreeActions.stopTerminals(
      { worktreePath: workingDirectory, branch },
      input.terminalIds,
    );
    yield* input.cleanup === "all_owned"
      ? stopTerminals.pipe(
          Effect.mapError(
            (cause) =>
              new HostOperationError({
                operation: "workspaceSession.create.cleanup",
                message: `Workspace Session creation failed: ${startFailure}\nCould not stop worktree action terminals ${cause.terminalIds.join(", ")}: ${cause.cause.map((failure) => failure.message).join("; ")}. OpenDucktor kept worktree ${workingDirectory} and branch ${branch}. Close these terminals before removing these resources.`,
                cause,
              }),
          ),
        )
      : stopWorktreeActionTerminals(stopTerminals, {
          operation: "workspaceSession.create.cleanup",
          message: `Workspace Session creation failed: ${startFailure}`,
        });
    const { ownedTrackingRef } = input;
    const cleanupSteps: Effect.Effect<void, HostError>[] = [
      Effect.gen(function* () {
        if (yield* git.isRegisteredWorktree(repoPath, workingDirectory))
          yield* git.removeWorktree(repoPath, workingDirectory, true);
      }),
      Effect.gen(function* () {
        if (!(yield* filesystem.exists(workingDirectory))) return;
        if (!(yield* worktreeFiles.pathIsWithinRoot(namespace, workingDirectory))) {
          return yield* invalidTargetField(
            "workingDirectory",
            `Cannot clean Workspace Session directory outside its namespace: ${workingDirectory}`,
          );
        }
        yield* worktreeFiles.removePathIfPresent(workingDirectory);
      }),
      Effect.gen(function* () {
        if (input.createBranch && (yield* git.referenceExists(repoPath, `refs/heads/${branch}`)))
          yield* git.deleteLocalBranch(repoPath, branch, true);
      }),
      ownedTrackingRef !== null
        ? git.deleteOwnedReference(repoPath, ownedTrackingRef)
        : Effect.void,
    ];
    const failures: Cause.Cause<HostError>[] = [];
    for (const cleanup of cleanupSteps) {
      const cleaned = yield* Effect.exit(cleanup);
      if (Exit.isFailure(cleaned)) {
        failures.push(cleaned.cause);
        if (input.cleanup !== "all_owned") break;
      }
    }
    if (failures.length > 0)
      return yield* new HostOperationError({
        operation: "workspaceSession.create.cleanup",
        message: `Workspace Session creation failed: ${startFailure}\nCleanup for worktree ${workingDirectory} and branch ${branch} also failed: ${failures.map(Cause.pretty).join("; ")}. Inspect these resources before retrying.`,
        cause: { creation: startFailure, cleanup: failures },
        details: { workingDirectory, branch },
      });
    yield* updateStartupSteps((steps) =>
      steps.step({
        id: "cleanup",
        label: "Remove new worktree",
        state: "completed",
        resources: [
          { kind: "worktree", value: workingDirectory, state: "removed" },
          { kind: "branch", value: branch, state: input.createBranch ? "removed" : "reused" },
        ],
      }),
    );
  });

/**
 * Prepares a new Workspace Session worktree: it checks a named branch, creates the worktree, its
 * upstream, and its copied files, reads its canonical folder, and runs the worktree-creation
 * actions. A failure before Git created the worktree fails at once. A later failure or an
 * interruption rolls the worktree back, then ends with the failure of the preparation. `actionRun`
 * runs the worktree-creation actions. The caller creates it for the new worktree, so it can wait
 * for the results of the actions that continue in their terminals.
 */
export const prepareWorkspaceWorktree = (
  ports: WorkspaceWorktreePreparationPorts,
  input: {
    workspaceId: string;
    sessionId: string;
    repoPath: string;
    namespace: string;
    workingDirectory: string;
    branch: string;
    createBranch: boolean;
    startPoint: string | null;
    upstreamRemote: string | null;
    copyPaths: readonly string[];
    checkBranch: boolean;
    actions: RepoActions;
    cleanup: WorkspaceWorktreeCleanup;
  },
  actionRun: WorktreeActionRun,
): Effect.Effect<WorkspaceWorktreeSetup, HostError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { git, worktreeFiles } = ports;
      const { repoPath, workingDirectory, branch, createBranch, upstreamRemote } = input;
      if (input.checkBranch) yield* validateWorktreeBranch(git, repoPath, branch, true);
      if (createBranch && upstreamRemote) {
        yield* requireRemoteUpstreamFetchMapping(git, repoPath, upstreamRemote, branch);
      }
      yield* worktreeFiles.ensureDirectory(input.namespace);
      yield* restore(Effect.void);
      yield* startupStep(
        { id: "checkout", label: "Create workspace worktree", details: [workingDirectory, branch] },
        git
          .createWorktree(
            repoPath,
            workingDirectory,
            branch,
            createBranch,
            createBranch ? (input.startPoint ?? undefined) : undefined,
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new HostOperationError({
                  operation: "workspaceSession.create.acquire",
                  message: `Git did not confirm worktree creation at ${workingDirectory} for branch ${branch}. Inspect the directory and branch before retrying. No automatic cleanup ran.\n${cause.message}`,
                  cause,
                }),
            ),
          ),
        () => ({
          resources: [
            { kind: "worktree", value: workingDirectory, state: "created" },
            { kind: "branch", value: branch, state: createBranch ? "created" : "reused" },
          ],
        }),
      );
      let ownedTrackingRef: OwnedTrackingRef | null = null;
      const setup = yield* Effect.exit(
        Effect.gen(function* () {
          if (upstreamRemote) {
            // Git created the worktree and the branch together, so the upstream follows at once.
            ownedTrackingRef = yield* startupStep(
              { id: "upstream", label: "Set branch upstream" },
              git.configureBranchUpstream(
                repoPath,
                workingDirectory,
                branch,
                upstreamRemote,
                false,
              ),
            );
          }
          yield* restore(
            copyWorktreeConfiguredFiles(worktreeFiles, repoPath, workingDirectory, [
              ...input.copyPaths,
            ]),
          );
          const canonicalPath = yield* git.canonicalizePath(workingDirectory);
          yield* restore(
            runWorkspaceSessionWorktreeActions(actionRun, {
              owner: { workspaceId: input.workspaceId, sessionId: input.sessionId },
              actions: input.actions,
            }),
          );
          return canonicalPath;
        }),
      );
      if (Exit.isSuccess(setup))
        return {
          canonicalPath: setup.value,
          ownedTrackingRef,
          terminalIds: actionRun.terminalIds(),
        };
      yield* rollbackWorkspaceWorktree(ports, {
        ...input,
        ownedTrackingRef,
        terminalIds: actionRun.terminalIds(),
        startFailure: Cause.pretty(setup.cause),
      });
      return yield* Effect.failCause(setup.cause);
    }),
  );

/** The removed worktree of a Workspace Session that a restore creates again. */
type WorkspaceWorktreeRestoreInput = {
  repoPath: string;
  /** The branch that a failed restore must not delete: the default target branch. */
  protectedBranch: string;
  workingDirectory: string;
  branch: string;
};

/** Stops the action terminals of a restored worktree, then removes it and its branch again. */
export const rollbackRestoredWorkspaceWorktree = (
  { git, filesystem, worktreeFiles, worktreeActions }: WorkspaceWorktreePreparationPorts,
  input: WorkspaceWorktreeRestoreInput & RestoredWorktreeSetup & { startFailure: string },
): Effect.Effect<void, HostError> =>
  Effect.gen(function* () {
    const { workingDirectory, branch, startFailure } = input;
    yield* stopWorktreeActionTerminals(
      worktreeActions.stopTerminals({ worktreePath: workingDirectory, branch }, input.terminalIds),
      {
        operation: "workspaceSession.restore.cleanup",
        message: `Workspace Session restore failed: ${startFailure}`,
      },
    );
    const cleanup = yield* Effect.exit(
      removeSessionWorktreeOnMachine(
        { git, filesystem, worktreeFiles },
        {
          repoPath: input.repoPath,
          protectedBranch: input.protectedBranch,
          workingDirectory,
          worktreePath: workingDirectory,
          branchName: branch,
        },
        null,
      ),
    );
    if (Exit.isFailure(cleanup)) {
      return yield* new HostOperationError({
        operation: "workspaceSession.restore.cleanup",
        message: `Workspace Session restore failed: ${startFailure}\nGit cleanup also failed: ${Cause.pretty(cleanup.cause)}`,
        cause: { restore: startFailure, cleanup: cleanup.cause },
      });
    }
  });

/**
 * Restores the removed worktree of a Workspace Session: it checks the folder, the branch, and the
 * target branch, creates the worktree again from the target branch, copies the configured files,
 * runs the worktree-creation actions, and checks the restored worktree. A failure after Git created
 * the worktree, or an interruption, removes it again, then ends with the failure of the restore.
 * `actionRun` runs the worktree-creation actions, as for `prepareWorkspaceWorktree`.
 */
export const restoreWorkspaceWorktree = (
  ports: WorkspaceWorktreePreparationPorts,
  input: WorkspaceWorktreeRestoreInput & {
    workspaceId: string;
    sessionId: string;
    startPoint: string;
    fetchRemote?: string | null | undefined;
    targetBranchName: string;
    copyPaths: readonly string[];
    actions: RepoActions;
  },
  actionRun: WorktreeActionRun,
): Effect.Effect<RestoredWorktreeSetup, HostError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { git, remoteFetch, filesystem, worktreeFiles } = ports;
      const { repoPath, workingDirectory, branch } = input;
      if (
        (yield* filesystem.exists(workingDirectory)) ||
        (yield* git.isRegisteredWorktree(repoPath, workingDirectory))
      ) {
        return yield* new HostValidationError({
          field: "workingDirectory",
          message: `Cannot restore into an existing worktree or directory: ${workingDirectory}. Move it before retrying.`,
        });
      }
      if (yield* git.referenceExists(repoPath, `refs/heads/${branch}`)) {
        return yield* new HostValidationError({
          field: "branchName",
          message: `Cannot restore because branch ${branch} already exists. Rename it before retrying.`,
        });
      }
      const fetchRemote = input.fetchRemote?.trim() || null;
      if (fetchRemote) {
        const fetched = yield* restore(
          verifyRemoteFetchCoverage(repoPath, fetchRemote, input.startPoint).pipe(
            Effect.flatMap((remoteBranch) =>
              remoteFetch.fetchTargetRef({
                repoPath,
                remote: fetchRemote,
                sourceRef: `refs/heads/${remoteBranch}`,
                trackingRef: input.startPoint,
              }),
            ),
            Effect.mapError(
              (cause) =>
                new HostOperationError({
                  operation: "worktreeStart.fetchTarget",
                  message: cause.message,
                  cause,
                  details: { repoPath, remote: fetchRemote, targetBranch: input.targetBranchName },
                }),
            ),
          ),
        );
        if (fetched.outcome === "missing") {
          return yield* new HostValidationError({
            field: "targetBranch",
            message: `Target branch ${input.targetBranchName} no longer exists on remote ${fetchRemote} for repository ${repoPath}. Retry or select another target branch.`,
          });
        }
      }
      if (!(yield* git.referenceExists(repoPath, input.startPoint))) {
        return yield* new HostValidationError({
          field: "targetBranch",
          message: fetchRemote
            ? `Target branch ${input.targetBranchName} no longer exists on remote ${fetchRemote} for repository ${repoPath}. Retry or select another target branch.`
            : `Target branch ${input.targetBranchName} does not exist in repository ${repoPath}. Retry or select another target branch.`,
        });
      }
      yield* git.createWorktree(repoPath, workingDirectory, branch, true, input.startPoint).pipe(
        Effect.mapError(
          (cause) =>
            new HostOperationError({
              operation: "workspaceSession.restore.acquire",
              message: `Git did not confirm worktree creation at ${workingDirectory} for branch ${branch}. Inspect the directory and branch before retrying. No automatic cleanup ran.\n${cause.message}`,
              cause,
            }),
        ),
      );
      const setup = yield* Effect.exit(
        restore(
          Effect.gen(function* () {
            yield* worktreeFiles.copyConfiguredPaths(repoPath, workingDirectory, [
              ...input.copyPaths,
            ]);
            yield* runWorkspaceSessionWorktreeActions(actionRun, {
              owner: { workspaceId: input.workspaceId, sessionId: input.sessionId },
              actions: input.actions,
            });
            yield* validateWorkspaceSessionTarget({ git }, repoPath, {
              kind: "local_worktree",
              workingDirectory,
              branchName: branch,
              worktreeState: "present",
            });
          }),
        ),
      );
      if (Exit.isSuccess(setup)) return { terminalIds: actionRun.terminalIds() };
      yield* rollbackRestoredWorkspaceWorktree(ports, {
        ...input,
        terminalIds: actionRun.terminalIds(),
        startFailure: Cause.pretty(setup.cause),
      });
      return yield* Effect.failCause(setup.cause);
    }),
  );
