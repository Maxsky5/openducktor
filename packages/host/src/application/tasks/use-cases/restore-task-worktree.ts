import {
  TASK_CLOSED_STATE,
  type TaskWorktreeRecoveryInput,
  type TaskWorktreeRestoreInput,
  type TaskWorktreeRestoreOption,
  type TaskWorktreeRestoreSource,
} from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { LOCAL_BRANCH_REF_PREFIX } from "../../../domain/git/branch-refs";
import { buildBranchName, targetBranchName } from "../../../domain/task";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import { selectedRunnerId } from "../../../ports/runner-registry-port";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { branchOwnershipSettings } from "../../workspaces/shared-setting-needs";
import { canonicalCheckoutPath } from "../support/canonical-checkout-path";
import { taskWorktreeRecoveryRequired } from "../worktrees/task-worktree-recovery";
import { ownsTaskBranch } from "../support/task-branch-ownership";
import {
  loadTaskTargetBranch,
  pickStartPoint,
  taskWorktreeStartPointCandidates,
} from "../support/task-branches";
import type { TaskServiceUseCaseInput } from "../task-dependencies";
import type { TaskIdInput } from "../task-inputs";
import { checkTaskPlacement } from "../worktrees/task-placement";

const invalid = (message: string) => new HostValidationError({ field: "taskId", message });

type RestoreServices = Pick<
  TaskServiceUseCaseInput,
  | "taskStore"
  | "gitPort"
  | "worktreeStart"
  | "taskSessionLifecycleCoordinator"
  | "workspaceSettingsService"
> & {
  taskCleanup: Pick<TaskServiceUseCaseInput["taskCleanup"], "readTaskCheckout">;
};

export const createTaskWorktreeRestore = (services: RestoreServices) => {
  const {
    taskStore,
    gitPort,
    worktreeStart,
    taskSessionLifecycleCoordinator: lifecycle,
  } = services;

  const inspect = (input: TaskIdInput) =>
    Effect.gen(function* () {
      const task = yield* taskStore.getTask(input);
      if (task.status === TASK_CLOSED_STATE || !task.runnerId)
        return yield* invalid("Select an open task that has a runner to restore its worktree.");
      yield* checkTaskPlacement(task, yield* selectedRunnerId);
      const settings = yield* services.workspaceSettingsService.readRepoSettings(input);
      const config = yield* requireShared(settings, branchOwnershipSettings([task]));
      const repoPath = yield* canonicalCheckoutPath(gitPort, config);
      const [checkout, { branches, remotes }] = yield* Effect.all(
        [services.taskCleanup.readTaskCheckout(input), gitPort.readBranchRefs(repoPath)],
        { concurrency: 2 },
      );
      const owner = {
        ...checkout,
        taskId: task.id,
        targetBranch: targetBranchName(task, config.defaultTargetBranch),
      };
      const local = branches.filter(
        ({ isRemote, name, worktreePath }) =>
          !isRemote && ownsTaskBranch(config.branchPrefix, owner, name, worktreePath),
      );
      return { task, config, settings, repoPath, remotes, local, owner };
    });

  type Checkout = Effect.Success<ReturnType<typeof inspect>>;

  const listRestoreOptions = ({ local, remotes, repoPath, config, owner, task }: Checkout) =>
    Effect.gen(function* () {
      if (local.length)
        return local.map(({ name }) => ({ kind: "local" as const, branch: name, remote: null }));

      // Tracking refs can outlive a branch or be absent after a fresh clone.
      const listRemote = (remote: string) =>
        Effect.gen(function* () {
          const result = yield* Effect.result(gitPort.listBranches(repoPath, remote));
          if (Result.isFailure(result)) {
            const error = result.failure;
            if (!(error instanceof HostOperationError) || error.operation !== "git.ls-remote")
              return yield* error;
            return [{ kind: "unavailable" as const, remote, message: error.message }];
          }
          return result.success
            .filter(({ name }) => ownsTaskBranch(config.branchPrefix, owner, name))
            .map(({ name }) => ({ kind: "remote" as const, remote, branch: name }));
        });
      // Both clients preselect the first branch, and the work of a task normally goes to origin.
      const ordered = remotes.toSorted((a, b) => Number(b === "origin") - Number(a === "origin"));
      const choices: TaskWorktreeRestoreOption[] = (yield* Effect.forEach(ordered, listRemote, {
        concurrency: 4,
      })).flat();
      // Only offer the target if every remote confirmed that the task branch is gone.
      if (choices.length) return choices;
      const { branch: target } = yield* loadTaskTargetBranch(config, { task, repoPath });
      return [{ kind: "target" as const, branch: target.branch, remote: target.remote ?? null }];
    });

  const isSourceAvailable = (checkout: Checkout, source: TaskWorktreeRestoreSource) =>
    Effect.gen(function* () {
      const { local, remotes, owner, config } = checkout;
      if (source.kind === "local")
        return source.remote === null && local.some(({ name }) => name === source.branch);
      if (local.length) return false;
      // The fetch checks the selected remote branch. A fresh start must check all remotes again.
      if (source.kind === "remote")
        return (
          source.remote !== null &&
          remotes.includes(source.remote) &&
          ownsTaskBranch(config.branchPrefix, owner, source.branch)
        );
      const [choice] = yield* listRestoreOptions(checkout);
      return (
        choice?.kind === "target" &&
        choice.branch === source.branch &&
        choice.remote === source.remote
      );
    });

  const restoreStartPoint = (
    { repoPath, config }: Checkout,
    { workspaceId, taskId, source }: TaskWorktreeRestoreInput,
  ) =>
    Effect.gen(function* () {
      // A local branch is already checked by name. prepareTask checks the folder before attaching it.
      if (source.kind === "local")
        return { reference: LOCAL_BRANCH_REF_PREFIX + source.branch, upstreamRemote: null };
      const plan = yield* taskWorktreeStartPointCandidates(config, {
        repoPath,
        task: {
          id: taskId,
          targetBranch: { branch: source.branch, ...(source.remote && { remote: source.remote }) },
        },
      });
      const { worktree } = yield* worktreeStart.inspectTask({
        workspaceId,
        taskId,
        repoPath,
        role: "restore",
        targetWorkingDirectory: null,
        references: plan.candidates.map(({ reference }) => reference),
        fetchRemote: plan.remote,
      });
      if (!worktree) return yield* invalid(`Check that ${repoPath} is a Git repository.`);
      const read = yield* Effect.fromResult(worktree);
      if (read.exists) return yield* invalid("The worktree already exists. Refresh the task.");
      if (read.fetch) yield* Effect.fromResult(read.fetch);
      return yield* pickStartPoint(plan, read.references, repoPath);
    });

  return {
    taskWorktreeRecoveryRequired: (input: TaskWorktreeRecoveryInput) =>
      taskWorktreeRecoveryRequired(taskStore, worktreeStart, input),
    getTaskWorktreeRestoreOptions: (input: TaskIdInput) =>
      inspect(input).pipe(Effect.flatMap(listRestoreOptions)),
    restoreTaskWorktree: (request: TaskWorktreeRestoreInput) =>
      Effect.gen(function* () {
        const { workspaceId, taskId, source } = request;
        const input = { workspaceId, taskId };
        yield* lifecycle.acquireLifecycle(workspaceId, [taskId], "restore task worktree");
        const worktreePath = yield* worktreeStart.resolveTaskWorktree(input);
        yield* lifecycle.acquireWorktreeLifecycle([worktreePath]);
        const checkout = yield* inspect(input);
        const { task, config, settings, repoPath, owner } = checkout;
        if (!(yield* isSourceAvailable(checkout, source)))
          return yield* invalid("The available branches changed. Check the restore options again.");
        const branch =
          source.kind === "target"
            ? buildBranchName(config.branchPrefix, task.id, task.title)
            : source.branch;
        if (branch === owner.targetBranch)
          return yield* invalid(
            "The task branch would replace the target branch. Change the task branch prefix.",
          );
        const setup = yield* requireShared(settings, [
          "worktreeCopyPaths",
          "actions",
          "environment",
        ]);
        const start = yield* restoreStartPoint(checkout, request);
        yield* worktreeStart.prepareTask({
          ...input,
          repoPath,
          branch,
          startPoint: start.reference,
          upstreamRemote: start.upstreamRemote,
          restoreFrom: source.kind,
          copyPaths: setup.worktreeCopyPaths,
          actions: setup.actions,
          ...(Object.keys(setup.environment).length > 0 && { environment: setup.environment }),
        });
      }).pipe(Effect.scoped),
  };
};
