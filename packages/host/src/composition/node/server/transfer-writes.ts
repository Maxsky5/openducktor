import { z } from "zod";
import { Deferred, Effect } from "effect";
import {
  gitChatOwnerSchema,
  type HostCommandInputRecord,
  type HostCommandName,
} from "@openducktor/contracts";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { withRunner, type RunnerConnection } from "../../../ports/runner-registry-port";
import { resourceScope } from "../../../interface/runner-link/server/resource-scope";
import { toHostOperationError } from "../../../effect/host-errors";
import { invalid, settings } from "./transfer-review";
import type { NodeServerServices } from "./node-server-handlers";
import type { Active } from "./transfer-admission";

type Write = {
  scope: ReturnType<typeof resourceScope>;
  path: string | null;
  done: Deferred.Deferred<void>;
};

export function createTransferWrites(services: NodeServerServices, running: Map<string, Active>) {
  const writes = new Set<Write>();
  const canonical = (connection: RunnerConnection, path: string) =>
    withRunner(
      connection,
      services.ports.runner.worktreeFiles.resolveWorktreeRemovalPath(path),
    ).pipe(Effect.map(normalizePathForComparison));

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
      const tree = review.review.worktree!;
      if (!path || tree.source === "checkout" || tree.source === "shared") return false;
      const runner = review.ready.source;
      const root = yield* canonical(runner, tree.sourceDirectory);
      const candidate = yield* canonical(runner, path);
      return (
        candidate === root || candidate.startsWith(root + "/") || candidate.startsWith(root + "\\")
      );
    });

  const admit = (command: HostCommandName, args: HostCommandInputRecord) =>
    Effect.gen(function* () {
      const scope = resourceScope(args);
      const path =
        z
          .string()
          .min(1)
          .safeParse(args.workingDir ?? args.rootPath ?? args.worktreePath ?? args.workingDirectory)
          .data ?? null;
      const write = { scope, path, done: Deferred.makeUnsafe<void>() };
      yield* Effect.acquireRelease(
        Effect.sync(() => writes.add(write)),
        () => {
          writes.delete(write);
          return Deferred.succeed(write.done, undefined);
        },
      );
      if (command.startsWith("git_") && args.gitChatOwner !== undefined) {
        const chat = gitChatOwnerSchema.safeParse(args.gitChatOwner);
        if (!chat.success || chat.data.workspaceId !== args.workspaceId)
          return yield* invalid("Select the workspace of this chat before changing Git state.");
        scope.sessionId = chat.data.sessionId;
        delete args.gitChatOwner;
        const saved = yield* services.workspaceSessions.store.get(chat.data);
        if (saved.runnerId !== args.runnerId || saved.archivedAt !== null)
          return yield* invalid("Reopen the current chat before changing Git state.");
        const runner = yield* services.ports.runners.registry.resolve({
          runnerId: saved.runnerId,
          workspaceId: chat.data.workspaceId,
        });
        const directory =
          path ?? (yield* settings(services, runner, chat.data.workspaceId)).repoPath;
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
