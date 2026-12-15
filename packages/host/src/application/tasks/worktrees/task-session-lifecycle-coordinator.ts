import { Effect, type Scope, TxReentrantLock } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { HostOperationError } from "../../../effect/host-errors";

export type TaskSessionLifecycleCoordinator = ReturnType<
  typeof createTaskSessionLifecycleCoordinator
>;

/**
 * The worktree gates of a runner. Native runtimes read a worktree under its read gate, and a
 * worktree change holds its write gate. Ownership is per fiber, so a fiber that holds a gate can
 * take it again. A gate never fails: a gate of another process that does not answer is a broken
 * link, which ends the host.
 */
export type WorktreeGates = {
  /** Holds the write gates of `paths` while the scope is open. */
  acquireWorktreeLifecycle(paths: readonly string[]): Effect.Effect<void, never, Scope.Scope>;
  /** Holds the read gate of `path` while the scope is open. */
  acquireWorktreeRead(path: string): Effect.Effect<void, never, Scope.Scope>;
  runWorktreeRead<Value, Error, Requirements>(
    path: string,
    read: Effect.Effect<Value, Error, Requirements>,
  ): Effect.Effect<Value, Error, Requirements>;
};

/** The worktree gates of this process. */
export const createWorktreeGates = () => {
  const worktreeGates = new Map<string, TxReentrantLock.TxReentrantLock>();
  const worktreeGate = (path: string): TxReentrantLock.TxReentrantLock => {
    const pathKey = normalizePathForComparison(path);
    const current = worktreeGates.get(pathKey);
    if (current) {
      return current;
    }
    const gate = Effect.runSync(TxReentrantLock.make());
    worktreeGates.set(pathKey, gate);
    return gate;
  };
  return {
    acquireWorktreeLifecycle(paths: readonly string[]) {
      const uniquePaths = [...new Set(paths.map(normalizePathForComparison))].sort();
      return Effect.gen(function* () {
        for (const path of uniquePaths) {
          const gate = worktreeGate(path);
          yield* TxReentrantLock.writeLock(gate);
        }
      });
    },
    acquireWorktreeRead(path: string) {
      return TxReentrantLock.readLock(worktreeGate(path)).pipe(Effect.asVoid);
    },
    runWorktreeRead<Value, Error, Requirements>(
      path: string,
      read: Effect.Effect<Value, Error, Requirements>,
    ): Effect.Effect<Value, Error, Requirements> {
      return TxReentrantLock.withReadLock(worktreeGate(path), read);
    },
  };
};

/**
 * The task and workspace lifecycle locks of the server, with the worktree gates of the runner.
 * `gates` defaults to the gates of this process.
 */
export const createTaskSessionLifecycleCoordinator = (gates: WorktreeGates) => {
  // Independent sessions can run together. Task and workspace changes need exclusive access.
  type Access = "exclusive" | "session";
  const lifecycleLocks = new Map<string, { access: Access; count: number }>();
  const workspaceLifecycleLocks = new Set<string>();
  const taskKey = (workspaceId: string, taskId: string): string => `${workspaceId}\0${taskId}`;
  const hasTaskLifecycle = (workspaceId: string): boolean => {
    const prefix = `${workspaceId}\0`;
    return [...lifecycleLocks.keys()].some((key) => key.startsWith(prefix));
  };
  const acquireWorkspaceLifecycle = (workspaceId: string, operation: string) =>
    Effect.acquireRelease(
      Effect.gen(function* () {
        if (workspaceLifecycleLocks.has(workspaceId) || hasTaskLifecycle(workspaceId)) {
          return yield* Effect.fail(
            new HostOperationError({
              operation: `workspace.${operation}.task_lifecycle_guard`,
              message: `Cannot ${operation} while a task lifecycle operation is in progress for workspace ${workspaceId}. Wait for it to finish and retry.`,
              details: { workspaceId },
            }),
          );
        }
        workspaceLifecycleLocks.add(workspaceId);
      }),
      () => Effect.sync(() => workspaceLifecycleLocks.delete(workspaceId)),
    );

  return {
    acquireLifecycle(
      workspaceId: string,
      taskIds: string[],
      operation: string,
      access: Access = "exclusive",
    ) {
      return Effect.acquireRelease(
        Effect.gen(function* () {
          if (workspaceLifecycleLocks.has(workspaceId)) {
            return yield* Effect.fail(
              new HostOperationError({
                operation: `task.${operation}.lifecycle_guard`,
                message: `Cannot ${operation} while a workspace lifecycle operation is in progress for workspace ${workspaceId}.`,
                details: { workspaceId, taskIds },
              }),
            );
          }
          const existingLifecycle = taskIds.find((taskId) => {
            const held = lifecycleLocks.get(taskKey(workspaceId, taskId));
            return held && (held.access === "exclusive" || access === "exclusive");
          });
          if (existingLifecycle) {
            return yield* Effect.fail(
              new HostOperationError({
                operation: `task.${operation}.lifecycle_guard`,
                message: `Cannot ${operation} while another lifecycle operation is in progress for task ${existingLifecycle}.`,
                details: { workspaceId, taskIds },
              }),
            );
          }
          for (const taskId of taskIds) {
            const key = taskKey(workspaceId, taskId);
            const held = lifecycleLocks.get(key);
            if (held) held.count++;
            else lifecycleLocks.set(key, { access, count: 1 });
          }
        }),
        () =>
          Effect.sync(() => {
            for (const taskId of taskIds) {
              const key = taskKey(workspaceId, taskId);
              const held = lifecycleLocks.get(key)!;
              held.count--;
              if (held.count === 0) lifecycleLocks.delete(key);
            }
          }),
      );
    },
    runWorkspaceLifecycle<Value, Error, Requirements>(
      workspaceId: string,
      operation: string,
      effect: Effect.Effect<Value, Error, Requirements>,
    ) {
      return Effect.scoped(
        acquireWorkspaceLifecycle(workspaceId, operation).pipe(Effect.andThen(effect)),
      );
    },
    acquireWorktreeLifecycle: gates.acquireWorktreeLifecycle,
    acquireWorktreeRead: gates.acquireWorktreeRead,
    runWorktreeRead: gates.runWorktreeRead,
  };
};
