import type { TransferWrite } from "./transfer-intent";
import { Deferred, Effect } from "effect";
import { normalizePathForComparison } from "../../domain/path-comparison";
import { withRunner, type RunnerConnection } from "../../ports/runner-registry-port";

import { toHostOperationError } from "../../effect/host-errors";
import { invalid } from "./transfer-problem";
import { sourceDirectoryOf } from "./transfer-place";
import { settings } from "./transfer-worktree";
import type { TransferDependencies } from "./transfer-dependencies";
import type { Active } from "./transfer-admission";

type Write = {
  scope: TransferWrite["scope"];
  path: string | null;
  done: Deferred.Deferred<void>;
};

export function createTransferWrites(services: TransferDependencies, running: Map<string, Active>) {
  const writes = new Set<Write>();
  const canonical = (connection: RunnerConnection, path: string) =>
    withRunner(connection, services.worktreeFiles.resolveWorktreeRemovalPath(path)).pipe(
      Effect.map(normalizePathForComparison),
    );

  const matches = (active: Active, write: Write) =>
    Effect.gen(function* () {
      const { scope, path } = write;
      const { move, review } = active;
      if (scope.runnerIds.size && !scope.runnerIds.has(move.sourceRunnerId)) return false;
      if (
        scope.workspaceIds.has(move.workspaceId) &&
        (move.kind === "task"
          ? scope.taskId === move.taskId
          : review.family.ids.includes(scope.sessionId ?? ""))
      )
        return true;
      const { worktree, folder } = review.review;
      const shared = folder
        ? folder.activeSessions.length > 0
        : worktree?.source === "checkout" || worktree?.source === "shared";
      if (!path || shared) return false;
      const runner = review.ready.source;
      const root = yield* canonical(runner, sourceDirectoryOf(review.review));
      const candidate = yield* canonical(runner, path);
      return (
        candidate === root || candidate.startsWith(root + "/") || candidate.startsWith(root + "\\")
      );
    });

  const admit = ({ scope, path, chat }: TransferWrite) =>
    Effect.gen(function* () {
      const write = { scope, path, done: Deferred.makeUnsafe<void>() };
      yield* Effect.acquireRelease(
        Effect.sync(() => writes.add(write)),
        () => {
          writes.delete(write);
          return Deferred.succeed(write.done, undefined);
        },
      );
      if (chat) {
        const saved = yield* services.workspaceSessions.store.get(chat);
        if (saved.runnerId !== chat.runnerId || saved.archivedAt !== null)
          return yield* invalid("Reopen the current chat before changing Git state.");
        const runner = yield* services.runners.registry.resolve({
          runnerId: saved.runnerId,
          workspaceId: chat.workspaceId,
        });
        const directory = path ?? (yield* settings(services, runner, chat.workspaceId)).repoPath;
        if (
          !directory ||
          (yield* canonical(runner, directory)) !==
            (yield* canonical(runner, saved.executionTarget.workingDirectory))
        )
          return yield* invalid("The Git directory no longer matches this chat. Reopen it.");
      }
      for (const active of running.values())
        if (
          !active.move.decision &&
          active.move.phase !== "waiting" &&
          (yield* matches(active, write))
        )
          return yield* invalid("This work is moving. Cancel the move before making this change.");
    }).pipe(Effect.mapError((error) => toHostOperationError(error, "transfer.write")));
  const drain = (active: Active) =>
    Effect.forEach(
      [...writes],
      (write) =>
        Effect.gen(function* () {
          if (yield* matches(active, write)) yield* Deferred.await(write.done);
        }),
      { discard: true },
    );
  return { admit, drain };
}
