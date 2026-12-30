import type { GitTargetBranch, RepoConfig } from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { canonicalTargetBranch, checkoutBranch, targetBranchRef } from "../../../domain/task";
import { errorMessage, HostInvariantError, HostValidationError } from "../../../effect/host-errors";
import { worktreeTargetMissingError } from "../../git/worktree-target-errors";
import type { GitPort } from "../../../ports/git-port";
import type { ReferenceRead } from "../../../ports/worktree-start-port";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import type { TaskWorktreeService } from "../worktrees/task-worktree-service";
import { START_WORKTREE_SESSION_HINT } from "./task-workflow-events";

/**
 * The settings of the target of a task: the repository default, which only a task without its own
 * target uses. Callers require it with `targetBranchSettings`.
 */
export type TaskTargetSettings = Pick<RepoConfig, "defaultTargetBranch">;

type TaskTargetBranchInput = {
  repoPath: string;
  task: Pick<TaskRecord, "id" | "targetBranch" | "targetBranchError">;
};

export const loadTaskTargetBranch = (
  config: TaskTargetSettings,
  { task, repoPath }: TaskTargetBranchInput,
) =>
  Effect.gen(function* () {
    if (task.targetBranchError)
      return yield* new HostValidationError({
        field: "targetBranch",
        message: task.targetBranchError,
        details: { repoPath, taskId: task.id },
      });
    if (task.targetBranch) return { source: "task" as const, branch: task.targetBranch };
    return { source: "workspace" as const, branch: config.defaultTargetBranch };
  });

const taskTargetStartReference = (targetBranch: GitTargetBranch): string => {
  const remote = targetBranch.remote?.trim();
  if (!remote && checkoutBranch(targetBranch) === "@{upstream}") return "@{upstream}";
  return targetBranchRef(targetBranch);
};

/**
 * The exact start point reference of a new task worktree. A remote target uses its remote-tracking
 * ref and never falls back to a local branch of the same name.
 */
export const taskWorktreeStartPointCandidates = (
  config: TaskTargetSettings,
  input: TaskTargetBranchInput,
) =>
  Effect.gen(function* () {
    const { branch: targetBranch } = yield* loadTaskTargetBranch(config, input);
    const configuredTargetBranch = yield* Effect.try({
      try: () => canonicalTargetBranch(targetBranch),
      catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
    });
    const remote = targetBranch.remote?.trim() || null;
    const reference = yield* Effect.try({
      try: () => taskTargetStartReference(targetBranch),
      catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
    });
    const candidates = [{ reference, upstreamRemote: remote }];
    return { configuredTargetBranch, remote, candidates };
  });

/** The start point candidates of a new task worktree. */
export type TaskWorktreeStartPointPlan = Effect.Success<
  ReturnType<typeof taskWorktreeStartPointCandidates>
>;
/** The start point of a new task worktree, with the upstream of its new branch. */
export type TaskWorktreeStartPoint = TaskWorktreeStartPointPlan["candidates"][number];

/**
 * Picks the first candidate whose reference exists in the repository `repoPath`. `reads` has the
 * reads of the candidates in order, up to the first reference that exists. A failed read fails
 * the pick.
 */
export const pickStartPoint = (
  { configuredTargetBranch, remote, candidates }: TaskWorktreeStartPointPlan,
  reads: readonly ReferenceRead[],
  repoPath: string,
  context?: { runner: string; repository: string },
) =>
  Effect.gen(function* () {
    for (const candidate of candidates) {
      const read = reads.find(({ reference }) => reference === candidate.reference);
      if (read === undefined)
        return yield* Effect.die(
          new HostInvariantError({
            invariant: "task_worktree_start_point_read",
            message: `The start point reference ${candidate.reference} was not read before the pick.`,
          }),
        );
      if (yield* Effect.fromResult(read.exists)) return candidate;
    }
    if (context) {
      return yield* worktreeTargetMissingError({
        runner: context.runner,
        repository: context.repository,
        repoPath,
        target: configuredTargetBranch,
        remote,
      });
    }
    const baseDetails = { repoPath, targetBranch: configuredTargetBranch };
    const details = remote ? { ...baseDetails, remote } : baseDetails;
    return yield* new HostValidationError({
      field: "targetBranch",
      message: remote
        ? `Target branch ${configuredTargetBranch} no longer exists on remote ${remote} for repository ${repoPath}. Retry or select another target branch.`
        : `Target branch ${configuredTargetBranch} does not exist in repository ${repoPath}. Retry or select another target branch.`,
      details,
    });
  });

/** Reads the start point candidates with Git, up to the first reference that exists, and picks. */
export const resolveTaskWorktreeStartPoint = (
  gitPort: Pick<GitPort, "referenceExists">,
  config: TaskTargetSettings,
  input: TaskTargetBranchInput,
) =>
  Effect.gen(function* () {
    const plan = yield* taskWorktreeStartPointCandidates(config, input);
    const reads: ReferenceRead[] = [];
    for (const { reference } of plan.candidates) {
      const exists = yield* gitPort.referenceExists(input.repoPath, reference);
      reads.push({ reference, exists: Result.succeed(exists) });
      if (exists) break;
    }
    return yield* pickStartPoint(plan, reads, input.repoPath);
  });

const unavailableTaskBranch = <Details extends object>(error: HostValidationError<Details>) =>
  ({ kind: "unavailable", error }) as const;

export const inspectTaskBranches = (
  dependencies: {
    gitPort: GitPort;
    taskWorktreeService: TaskWorktreeService;
  },
  input: {
    workspaceId: string;
    repoPath: string;
    task: TaskRecord;
    operationLabel: string;
    config: TaskTargetSettings;
  },
) =>
  Effect.gen(function* () {
    const { workspaceId, repoPath, task, operationLabel } = input;
    const taskId = task.id;
    const taskWorktree = yield* dependencies.taskWorktreeService.getTaskWorktree({
      workspaceId,
      taskId,
    });
    if (!taskWorktree) {
      return unavailableTaskBranch(
        new HostValidationError({
          field: "taskId",
          message: `${operationLabel} requires a task worktree for task ${taskId}. ${START_WORKTREE_SESSION_HINT}`,
          details: { repoPath, taskId },
        }),
      );
    }
    const { workingDirectory } = taskWorktree;
    const currentBranch = yield* dependencies.gitPort.getCurrentBranch(workingDirectory);
    if (currentBranch.detached) {
      return unavailableTaskBranch(
        new HostValidationError({
          field: "workingDirectory",
          message: `${operationLabel} requires a task branch, but the task worktree is detached.`,
          details: { workingDirectory },
        }),
      );
    }
    const sourceBranch = currentBranch.name?.trim();
    if (!sourceBranch) {
      return unavailableTaskBranch(
        new HostValidationError({
          field: "workingDirectory",
          message: `${operationLabel} requires a task branch name.`,
          details: { workingDirectory },
        }),
      );
    }
    const { branch } = yield* loadTaskTargetBranch(input.config, { repoPath, task });
    const targetBranch = yield* Effect.try({
      try: () => checkoutBranch(branch),
      catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
    });
    return { kind: "available" as const, branches: { sourceBranch, targetBranch } };
  });

export const requireTaskBranches = (...args: Parameters<typeof inspectTaskBranches>) =>
  inspectTaskBranches(...args).pipe(
    Effect.flatMap((result) =>
      result.kind === "available" ? Effect.succeed(result.branches) : Effect.fail(result.error),
    ),
  );
