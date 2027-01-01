import { Cause, Effect, Exit, Option } from "effect";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort, OwnedTrackingRef } from "../../../ports/git-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { HostValidationError, toHostOperationError } from "../../../effect/host-errors";
import type { TaskWorktreeSetup, WorktreeStartPort } from "../../../ports/worktree-start-port";
import type { WorktreeActionRun, WorktreeActionRunner } from "../../actions/worktree-action-runner";
import { startupStep, updateStartupSteps } from "../../agent-sessions/session-startup-progress";
import { copyWorktreeConfiguredFiles } from "../../agent-sessions/worktree-setup-plan";
import { requireRemoteUpstreamFetchMapping } from "../git/worktree-target-fetch";
import { claimTaskBranch, createTaskBranch } from "./task-branch-claims";
import { failOperationAfterRollback } from "../../tasks/support/start-rollback-failure";
import {
  rollbackFailedTaskWorktree,
  type BranchRollback,
  type TaskStartRollbackError,
} from "./task-worktree-rollback";

/** The machine ports of a task worktree preparation and its rollback. */
type TaskWorktreePreparationPorts = {
  git: Pick<
    MachineGitPort,
    | "configureBranchUpstream"
    | "createWorktree"
    | "deleteLocalBranch"
    | "deleteOwnedReference"
    | "isRegisteredWorktree"
    | "readRemoteFetchRefspecs"
    | "removeWorktree"
  >;
  filesystem: Pick<FilesystemPort, "exists">;
  worktreeFiles: Pick<
    MachineWorktreeFilePort,
    | "copyConfiguredPaths"
    | "ensureDirectory"
    | "pathIsWithinRoot"
    | "removePathIfPresent"
    | "resolvePathWithinRoot"
    | "resolveWorktreePath"
  >;
  branchClaims: Pick<RunnerTaskBranchClaimsPort, "claim" | "release" | "readTask">;
  worktreeActions: WorktreeActionRunner;
};

/** A new task worktree to roll back, as its preparation set it up. */
type TaskWorktreeRollbackInput = TaskWorktreeSetup & {
  branchRollback?: BranchRollback;
  workspaceId: string;
  repoPath: string;
  worktreeBase: string;
  worktreePath: string;
  branch: string;
};

const cleanupStep = (worktreePath: string, branch: string) => ({
  id: "cleanup",
  label: "Remove new worktree",
  resources: [
    { kind: "worktree" as const, value: worktreePath, state: "retained" as const },
    { kind: "branch" as const, value: branch, state: "retained" as const },
  ],
});

/**
 * Stops the action terminals of a new task worktree, then removes its upstream ref, the worktree,
 * and its branch. The startup shows it as the cleanup step.
 */
export const rollbackTaskWorktree = (
  ports: TaskWorktreePreparationPorts,
  input: TaskWorktreeRollbackInput,
): Effect.Effect<void, TaskStartRollbackError> => {
  const { worktreePath, branch } = input;
  return startupStep(
    cleanupStep(worktreePath, branch),
    Effect.gen(function* () {
      yield* updateStartupSteps((steps) => steps.phase("settling"));
      yield* ports.worktreeActions.stopTerminals({ worktreePath, branch }, input.terminalIds);
      yield* rollbackFailedTaskWorktree(
        { gitPort: ports.git, ...ports },
        { workspaceId: input.workspaceId, repoPath: input.repoPath },
        worktreePath,
        branch,
        input.ownedTrackingRef,
        input.worktreeBase,
        input.branchRollback,
      );
    }),
    () => ({
      resources: [
        { kind: "worktree", value: worktreePath, state: "removed" },
        {
          kind: "branch",
          value: branch,
          state: input.branchRollback === "keep" ? "retained" : "removed",
        },
      ],
    }),
  );
};

/**
 * Prepares a new task worktree: the worktree folder, the worktree on its new branch, the branch
 * claim, the upstream, the copied files, and the worktree-creation actions. It waits for the
 * actions that the agent waits for. A failure rolls back what the preparation created, then fails.
 * An interruption stops the preparation before its next Git step, rolls it back, and ends.
 * `actionRun` runs the worktree-creation actions. The caller creates it for the new worktree, so it
 * can wait for the results of the actions that continue in their terminals.
 */
export const prepareTaskWorktree = (
  ports: TaskWorktreePreparationPorts,
  input: Parameters<WorktreeStartPort["prepareTask"]>[0] & {
    worktreeBase: string;
    worktreePath: string;
  },
  actionRun: WorktreeActionRun,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { workspaceId, taskId, repoPath, worktreePath, branch, upstreamRemote } = input;
      if (upstreamRemote) {
        yield* requireRemoteUpstreamFetchMapping(ports.git, repoPath, upstreamRemote, branch);
      }
      const reuseBranch = input.restoreFrom === "local";
      let branchRollback: BranchRollback = "deleteAndRelease";
      if (reuseBranch) branchRollback = "keep";
      else if (input.restoreFrom) {
        const claims = yield* ports.branchClaims
          .readTask({ workspaceId, taskId })
          .pipe(
            Effect.mapError((error) =>
              toHostOperationError(error, "worktreeStart.readBranchClaims"),
            ),
          );
        if (claims.includes(branch)) branchRollback = "delete";
      }
      if (input.restoreFrom) {
        if (yield* ports.filesystem.exists(worktreePath)) {
          return yield* new HostValidationError({
            field: "worktreePath",
            message: `The folder ${worktreePath} already exists. Refresh the task before restoring.`,
          });
        }
        // The registration can be the only link between the task and a branch that the user renamed.
        if (reuseBranch)
          yield* claimTaskBranch(
            ports.branchClaims,
            { workspaceId, repoPath, taskId },
            branch,
          ).pipe(
            Effect.mapError((error) => toHostOperationError(error, "worktreeStart.claimBranch")),
          );
        // Removing the folder outside Git can leave its registration behind.
        if (yield* ports.git.isRegisteredWorktree(repoPath, worktreePath)) {
          yield* ports.git.removeWorktree(repoPath, worktreePath, false);
        }
      }
      // A failure of the folder setup created nothing, so it fails without a rollback.
      yield* ports.worktreeFiles.ensureDirectory(input.worktreeBase);
      let created = false;
      let ownedTrackingRef: OwnedTrackingRef | null = null;
      // A preparation that created nothing still shows its cleanup step.
      const rollback = Effect.suspend(() =>
        created
          ? rollbackTaskWorktree(ports, {
              ...input,
              branchRollback,
              ownedTrackingRef,
              terminalIds: actionRun.terminalIds(),
            })
          : startupStep(cleanupStep(worktreePath, branch), Effect.void),
      );
      // Each Git step runs to its end. An interruption stops the preparation between the steps.
      const setup = yield* Effect.exit(
        Effect.gen(function* () {
          const markCreated = Effect.sync(() => {
            created = true;
          });
          yield* restore(Effect.void);
          // The task owns the new branch, so a later prefix change keeps it a task branch. A failed
          // claim also leaves the worktree for the rollback.
          yield* startupStep(
            { id: "checkout", label: "Create task worktree", details: [worktreePath, branch] },
            (reuseBranch
              ? ports.git.createWorktree(repoPath, worktreePath, branch, false)
              : createTaskBranch(
                  { gitPort: ports.git, branchClaims: ports.branchClaims },
                  { workspaceId, repoPath, taskId },
                  { branch, worktreePath, startPoint: input.startPoint },
                )
            ).pipe(
              Effect.tap(() => markCreated),
              Effect.catchTag("TaskBranchClaimError", ({ cause }) =>
                markCreated.pipe(Effect.andThen(Effect.fail(cause))),
              ),
            ),
            () => ({
              resources: [
                { kind: "worktree", value: worktreePath, state: "created" },
                { kind: "branch", value: branch, state: reuseBranch ? "retained" : "created" },
              ],
            }),
          );
          if (upstreamRemote) {
            yield* restore(Effect.void);
            // The setup undoes its own writes when it fails.
            ownedTrackingRef = yield* startupStep(
              { id: "upstream", label: "Set branch upstream", details: [upstreamRemote] },
              ports.git.configureBranchUpstream(
                repoPath,
                worktreePath,
                branch,
                upstreamRemote,
                input.restoreFrom !== "remote",
              ),
            );
          }
          yield* restore(
            copyWorktreeConfiguredFiles(ports.worktreeFiles, repoPath, worktreePath, [
              ...input.copyPaths,
            ]),
          );
          yield* restore(
            actionRun.run({ context: { workspaceId, taskId }, actions: input.actions }),
          );
        }),
      );
      if (Exit.isSuccess(setup))
        return {
          ownedTrackingRef,
          terminalIds: actionRun.terminalIds(),
        } satisfies TaskWorktreeSetup;
      if (Exit.hasInterrupts(setup)) {
        yield* rollback.pipe(Effect.orDie);
        return yield* Effect.interrupt;
      }
      const failure = Cause.findErrorOption(setup.cause);
      if (Option.isNone(failure)) return yield* Effect.die(Cause.squash(setup.cause));
      return yield* failOperationAfterRollback(rollback, failure.value, {
        operation: "task.build_start.prepare_worktree",
        details: { repoPath, taskId, worktreePath },
      });
    }),
  );
