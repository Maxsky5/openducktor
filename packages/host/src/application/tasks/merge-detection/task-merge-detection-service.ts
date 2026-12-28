import { runnerSyncFailure } from "../sync/runner-sync-failure";
import { groupSyncCandidates, type TaskSyncTargets } from "../sync/task-sync-targets";
import { requireShared, type RepoSettingsRead } from "../../workspaces/shared-repo-settings-reads";
import type {
  TaskAutoCloseFailure,
  TaskMergeStatusSnapshot,
  WorkspaceRef,
} from "@openducktor/contracts";
import { Clock, Effect, Exit, Scope } from "effect";
import { checkoutBranch } from "../../../domain/task";
import { requireCheckout } from "../../../domain/workspace-checkout";
import { errorMessage, HostOperationError, HostValidationError } from "../../../effect/host-errors";
import { createKeyedSharedFlight } from "../../../effect/shared-flight";
import type { GitPortError } from "../../../ports/git-port";
import type { TaskMergeGitPort } from "../../../ports/task-merge-git-port";
import type { SettingsConfigError } from "../../../ports/settings-config-port";
import type {
  TaskMergeCandidate,
  TaskStoreError,
  TaskStorePort,
} from "../../../ports/task-repository-ports";
import type { RemoteFetchService } from "../../git/remote-fetch-service";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../../workspaces/workspace-settings-service";
import { relatedTaskBranchTips, taskCheckout } from "../support/task-branch-tips";
import {
  type TaskTarget,
  type Entry,
  failedEntry,
  hasStatusChange,
  keptOf,
  type PendingCheck,
  planTaskCheck,
} from "./task-merge-entries";
import {
  BRANCH_PREFIX_SETTINGS,
  DEFAULT_TARGET_SETTINGS,
} from "../../workspaces/shared-setting-needs";

export type TaskMergeDetectionError =
  | GitPortError
  | HostOperationError
  | HostValidationError
  | SettingsConfigError
  | TaskStoreError
  | WorkspaceSettingsError;

export type TaskMergeDetectionService = {
  /** The latest snapshot of a workspace. It is empty before the first pass. */
  getSnapshot(workspace: WorkspaceRef): Effect.Effect<TaskMergeStatusSnapshot>;
  /**
   * Runs a pass that fetches the target remotes again, and returns its snapshot. It fails when the
   * workspace cannot run a pass.
   */
  checkWorkspace(
    workspace: WorkspaceRef,
  ): Effect.Effect<TaskMergeStatusSnapshot, TaskMergeDetectionError>;
  /**
   * Runs a scheduled pass of an open workspace. It skips a remote fetch of the last 5 minutes. A
   * call during a pass of the same workspace waits for that pass and gets its snapshot.
   */
  runPass(workspace: WorkspaceRef): Effect.Effect<TaskMergeStatusSnapshot, TaskMergeDetectionError>;
  /**
   * Keeps the merged tasks that one pull request sync could not close, in memory only. A task that
   * this sync did not fail to close loses its failure. It returns the failures of tasks that had
   * none before, so each blocked close notifies once.
   */
  recordAutoCloseFailures(
    workspace: WorkspaceRef,
    failures: ReadonlyArray<{ taskId: string; message: string }>,
    deferredTaskIds?: readonly string[],
  ): Effect.Effect<TaskAutoCloseFailure[]>;
  shutdown(): Effect.Effect<void>;
};

export type CreateTaskMergeDetectionServiceInput = {
  syncTargets: TaskSyncTargets;
  taskStore: Pick<TaskStorePort, "listMergeCandidates" | "listDirectMergeTaskIds">;
  /** The Git steps of a pass, which run on the runner. */
  mergeGit: TaskMergeGitPort;
  /** The fetch that the Git panel shares, so each remote fetches once for both. */
  remoteFetch: RemoteFetchService;
  workspaceSettingsService: Pick<
    WorkspaceSettingsService,
    "readRepoSettings" | "getWorkspaceCatalog"
  >;
  publish(snapshot: TaskMergeStatusSnapshot): void;
  logger: { error(message: string): Effect.Effect<void, unknown> };
};

export const createTaskMergeDetectionService = ({
  taskStore,
  syncTargets,
  mergeGit,
  remoteFetch,
  workspaceSettingsService,
  publish,
  logger,
}: CreateTaskMergeDetectionServiceInput): TaskMergeDetectionService => {
  const entries = new Map<string, Map<string, Entry>>();
  const autoCloseFailures = new Map<string, Map<string, TaskAutoCloseFailure>>();
  // The service scope owns each pass, so a caller that stops waiting does not stop it.
  const scope = Scope.makeUnsafe();
  const passes = createKeyedSharedFlight<string, TaskMergeStatusSnapshot, TaskMergeDetectionError>({
    scope,
  });

  const workspaceKey = (workspace: WorkspaceRef) => workspace.workspaceId;
  const snapshotOf = (workspace: WorkspaceRef): TaskMergeStatusSnapshot => ({
    workspaceId: workspace.workspaceId,
    tasks: [...(entries.get(workspaceKey(workspace))?.values() ?? [])].map((entry) => entry.status),
    autoCloseFailures: [...(autoCloseFailures.get(workspaceKey(workspace))?.values() ?? [])],
  });

  /** Why a workspace runs no pass, or null when it is open and its removal is complete. */
  const skipReason = (workspace: WorkspaceRef) =>
    Effect.gen(function* () {
      const catalog = yield* workspaceSettingsService.getWorkspaceCatalog();
      const matches = (record: WorkspaceRef) => record.workspaceId === workspace.workspaceId;
      if (catalog.incompleteRemovals.some((removal) => matches(removal.workspace))) {
        return "Workspace removal is incomplete. Finish removal from the workspace rail.";
      }
      if (catalog.openWorkspaces.some(matches)) return null;
      return catalog.closedWorkspaces.some(matches)
        ? "The workspace is closed. Reopen it to check the merge status of its tasks."
        : "The workspace is no longer registered. Open the workspace first.";
    });

  const startPass = (workspace: WorkspaceRef, force: boolean) =>
    passes.run(workspaceKey(workspace), detectWorkspace(workspace, force));

  const detectWorkspace = (workspace: WorkspaceRef, force: boolean) =>
    Effect.gen(function* () {
      const key = workspaceKey(workspace);
      const last = entries.get(key) ?? new Map<string, Entry>();
      const checkedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
      const detected = yield* Effect.result(detectEntries(workspace, last, checkedAt, force));
      if (detected._tag === "Failure") {
        // Each task keeps its last result and shows why this pass failed.
        const message = errorMessage(detected.failure);
        entries.set(
          key,
          new Map(
            [...last].map(([taskId, entry]) => [
              taskId,
              failedEntry(entry.status, message, checkedAt, entry),
            ]),
          ),
        );
        const failed = entries.get(key);
        if (failed && hasStatusChange(last, failed)) publish(snapshotOf(workspace));
        return yield* Effect.fail(detected.failure);
      }
      const { checked, failures } = detected.success;
      entries.set(key, checked);
      const snapshot = snapshotOf(workspace);
      // A pass that changes only check times publishes nothing, so readers keep their data.
      if (hasStatusChange(last, checked)) publish(snapshot);
      const failure = runnerSyncFailure("task-merge-detection.runners", failures);
      if (failure) return yield* Effect.fail(failure);
      return snapshot;
    });

  /** The repository default target, or why a task that inherits it cannot use it. */
  const readDefaultTarget = (repoSettings: RepoSettingsRead): Effect.Effect<TaskTarget> =>
    requireShared(repoSettings, DEFAULT_TARGET_SETTINGS).pipe(
      Effect.match({
        onSuccess: ({ defaultTargetBranch }) => ({ kind: "branch", branch: defaultTargetBranch }),
        onFailure: (failure) => ({ kind: "unavailable", message: errorMessage(failure) }),
      }),
    );

  /** The target of one task. Only a task without its own target uses the default. */
  const taskTarget = (
    task: Pick<TaskMergeCandidate, "targetBranch" | "targetBranchError">,
    defaultTarget: TaskTarget,
  ): TaskTarget => {
    if (task.targetBranchError) return { kind: "unavailable", message: task.targetBranchError };
    if (task.targetBranch) return { kind: "branch", branch: task.targetBranch };
    return defaultTarget;
  };

  const detectEntries = (
    workspace: WorkspaceRef,
    last: ReadonlyMap<string, Entry>,
    checkedAt: string,
    force: boolean,
  ) =>
    Effect.gen(function* () {
      const { workspaceId } = workspace;
      const next = new Map<string, Entry>();
      const failures: TaskMergeDetectionError[] = [];
      // A closed task is never a candidate, so the read leaves out the closed history.
      const candidates = yield* taskStore.listMergeCandidates({ workspaceId });
      // Without candidates, the pass makes no Git call.
      if (candidates.length === 0) return { checked: next, failures };
      const { groups, waiting } = groupSyncCandidates(yield* syncTargets(workspaceId), candidates);
      for (const task of waiting) {
        const previous = last.get(task.id);
        if (previous)
          next.set(
            task.id,
            failedEntry(
              previous.status,
              "The task runner is unavailable. Reconnect it to check the merge status.",
              checkedAt,
              previous,
            ),
          );
      }
      const directMergeTaskIds = new Set(yield* taskStore.listDirectMergeTaskIds({ workspaceId }));
      for (const { target: run, tasks } of groups.values()) {
        // A broken checkout must not stop the checks of the other runners.
        const detected = yield* Effect.result(
          run(detectCheckout(workspaceId, tasks, directMergeTaskIds, last, checkedAt, force)),
        );
        if (detected._tag === "Success") {
          for (const [taskId, entry] of detected.success) next.set(taskId, entry);
          continue;
        }
        failures.push(detected.failure);
        const message = errorMessage(detected.failure);
        for (const { id } of tasks) {
          const previous = last.get(id);
          if (previous) next.set(id, failedEntry(previous.status, message, checkedAt, previous));
        }
      }
      // The snapshot keeps the task order, whichever check ends first.
      const ordered = new Map<string, Entry>();
      for (const task of candidates) {
        const entry = next.get(task.id);
        if (entry) ordered.set(task.id, entry);
      }
      return { checked: ordered, failures };
    });

  const detectCheckout = (
    workspaceId: string,
    candidates: readonly TaskMergeCandidate[],
    directMergeTaskIds: ReadonlySet<string>,
    last: ReadonlyMap<string, Entry>,
    checkedAt: string,
    force: boolean,
  ) =>
    Effect.gen(function* () {
      const next = new Map<string, Entry>();
      // Read settings once per checkout. Each task needs the branch prefix. Only a task without
      // its own target needs the default target, so a broken default fails only those tasks.
      const repoSettings = yield* workspaceSettingsService.readRepoSettings({ workspaceId });
      const repoConfig = yield* requireShared(repoSettings, BRANCH_PREFIX_SETTINGS);
      const defaultTarget = yield* readDefaultTarget(repoSettings);
      const { repoPath } = yield* requireCheckout(repoConfig);
      // The runner resolves the task worktree of each candidate.
      const { gitRepoPath, taskWorktrees, branchTips, claims } = yield* mergeGit.readWorkspace({
        workspaceId,
        checkoutPath: repoPath,
        taskIds: candidates.map((task) => task.id),
      });

      const claimsByTask = new Map(claims.map((entry) => [entry.taskId, entry.branchClaims]));
      const candidatesById = new Map(candidates.map((task) => [task.id, task]));
      const pending: PendingCheck[] = [];
      for (const { taskId, worktreePath } of taskWorktrees) {
        const task = candidatesById.get(taskId);
        if (task === undefined) continue;
        const target = taskTarget(task, defaultTarget);
        const checkout = taskCheckout(
          worktreePath,
          { id: task.id, branchClaims: claimsByTask.get(task.id) ?? [] },
          target.kind === "branch" ? checkoutBranch(target.branch) : null,
        );
        const plan = planTaskCheck(task, {
          relatedTips: relatedTaskBranchTips(branchTips, repoConfig.branchPrefix, checkout),
          taskWorktreePath: checkout.worktreePath,
          target,
          hasPendingDirectMerge: directMergeTaskIds.has(task.id),
          last: last.get(task.id),
          checkedAt,
        });
        if (plan?.kind === "entry") next.set(task.id, plan.entry);
        if (plan?.kind === "check") pending.push(plan.check);
      }

      const failedRemotes = yield* fetchTargetRemotes(workspaceId, gitRepoPath, pending, force);
      const fetched: PendingCheck[] = [];
      for (const check of pending) {
        const { remote } = check.status.targetBranch;
        const fetchFailure = remote === undefined ? undefined : failedRemotes.get(remote);
        if (fetchFailure === undefined) fetched.push(check);
        // The local tips did not move, so the last check still holds for them.
        else
          next.set(
            check.status.taskId,
            failedEntry(check.status, fetchFailure, checkedAt, keptOf(check)),
          );
      }
      // A pass without a check left makes no Git call.
      const checked =
        fetched.length === 0
          ? { entries: [], failures: [] }
          : yield* mergeGit.checkTasks({ gitRepoPath, checkedAt, checks: fetched });
      for (const { taskIds, message } of checked.failures)
        yield* log(
          `Merge detection check failed for workspace ${workspaceId}, tasks ${taskIds.join(", ")}: ${message}`,
        );
      for (const entry of checked.entries) next.set(entry.status.taskId, entry);
      return next;
    });

  /**
   * Fetches every branch of each distinct target remote once. It returns the failure message of
   * each failed remote.
   */
  const fetchTargetRemotes = (
    workspaceId: string,
    gitRepoPath: string,
    pending: PendingCheck[],
    force: boolean,
  ) =>
    Effect.gen(function* () {
      const remotes = new Set<string>();
      for (const check of pending) {
        // A local target needs no fetch.
        const { remote } = check.status.targetBranch;
        if (remote !== undefined) remotes.add(remote);
      }
      const failedRemotes = new Map<string, string>();
      // Each remote has its own shared fetch, so the remotes fetch together.
      yield* Effect.forEach(
        remotes,
        (remote) =>
          Effect.gen(function* () {
            const fetched = yield* Effect.result(
              remoteFetch.fetch({ repoPath: gitRepoPath, remote, force }),
            );
            if (fetched._tag === "Success") return;
            const message = errorMessage(fetched.failure);
            yield* log(
              `Merge detection fetch failed for workspace ${workspaceId}, remote ${remote}: ${message}`,
            );
            failedRemotes.set(remote, message);
          }),
        { concurrency: "unbounded", discard: true },
      );
      return failedRemotes;
    });

  const log = (message: string) =>
    logger.error(message).pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "task-merge-detection.log",
            message: errorMessage(cause),
            cause,
          }),
      ),
    );

  return {
    getSnapshot: (workspace) => Effect.sync(() => snapshotOf(workspace)),
    checkWorkspace: (workspace) =>
      Effect.gen(function* () {
        const reason = yield* skipReason(workspace);
        if (reason !== null) {
          return yield* new HostValidationError({
            field: "workspaceId",
            message: reason,
            details: workspace,
          });
        }
        return yield* startPass(workspace, true);
      }),
    runPass: (workspace) => startPass(workspace, false),
    recordAutoCloseFailures: (workspace, failures, deferredTaskIds) =>
      Effect.gen(function* () {
        const key = workspaceKey(workspace);
        const last = autoCloseFailures.get(key) ?? new Map<string, TaskAutoCloseFailure>();
        const now = new Date(yield* Clock.currentTimeMillis).toISOString();
        // `failedAt` stays the time of the first failure, so a later sync changes only the message.
        const next = new Map(
          failures.map(({ taskId, message }) => [
            taskId,
            { taskId, message, failedAt: last.get(taskId)?.failedAt ?? now },
          ]),
        );
        for (const taskId of deferredTaskIds ?? []) {
          const previous = last.get(taskId);
          if (previous) next.set(taskId, previous);
        }
        if (next.size === 0) autoCloseFailures.delete(key);
        else autoCloseFailures.set(key, next);
        const changed =
          next.size !== last.size ||
          [...next.values()].some(
            (failure) => last.get(failure.taskId)?.message !== failure.message,
          );
        if (changed) publish(snapshotOf(workspace));
        return [...next.values()].filter((failure) => !last.has(failure.taskId));
      }),
    shutdown: () => Scope.close(scope, Exit.void),
  };
};
