import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  toHostOperationError,
  type HostError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import {
  checkoutCandidates,
  CurrentRunner,
  withRunner,
  type RunnerRegistryPort,
} from "../../../ports/runner-registry-port";
import type { TaskRecord } from "../../../ports/task-repository-ports";

export type RunOnCheckout = <A, E, R>(
  work: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | HostOperationErrorAggregate, R>;

export type TaskSyncTargets = (
  workspaceId: string,
) => Effect.Effect<ReadonlyMap<string, RunOnCheckout | null>, HostOperationErrorAggregate>;

const syncError = (error: HostError) => toHostOperationError(error, "tasks.sync");

export type TaskRunnerAccess = {
  onCheckout: (binding: RunnerWorkspaceRef) => RunOnCheckout;
  syncTargets: TaskSyncTargets;
};

export const createTaskRunnerAccess = (registry: RunnerRegistryPort): TaskRunnerAccess => {
  // A direct read needs the exact owner error. Only background sync can defer unavailable targets.
  const onCheckout: TaskRunnerAccess["onCheckout"] = (binding) => (work) =>
    Effect.flatMap(CurrentRunner, (current) => {
      const connection =
        current?.authority.runnerId === binding.runnerId
          ? registry.check(current, binding.workspaceId).pipe(Effect.as(current))
          : registry.resolve(binding);
      return connection.pipe(
        Effect.mapError((error) => toHostOperationError(error, "tasks.checkout")),
        Effect.flatMap((runner) => withRunner(runner, work)),
      );
    });
  const syncTargets: TaskSyncTargets = (workspaceId) =>
    Effect.gen(function* () {
      const targets = new Map<string, RunOnCheckout | null>();
      for (const { runnerId, status } of yield* checkoutCandidates(registry, workspaceId)) {
        targets.set(runnerId, status === "online" ? onCheckout({ workspaceId, runnerId }) : null);
      }
      return targets;
    }).pipe(Effect.mapError(syncError));
  return { onCheckout, syncTargets };
};

/** Count offline checkouts too. A disconnect cannot change where a task runs. */
export const groupSyncCandidates = <
  T extends Pick<TaskRecord, "runnerId" | "pendingRunnerId">,
  Target,
>(
  targets: ReadonlyMap<string, Target | null>,
  candidates: readonly T[],
) => {
  const sole = targets.size === 1 ? targets.keys().next().value : undefined;
  const groups = new Map<string, { target: Target; tasks: T[] }>();
  const waiting: T[] = [];
  for (const task of candidates) {
    const owner = task.runnerId ?? sole;
    const target = owner && !task.pendingRunnerId && targets.get(owner);
    if (!owner || !target) {
      waiting.push(task);
      continue;
    }
    const group = groups.get(owner);
    if (group) group.tasks.push(task);
    else groups.set(owner, { target, tasks: [task] });
  }
  return { groups, waiting };
};
