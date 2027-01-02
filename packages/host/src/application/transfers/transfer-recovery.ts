import {
  RUNNER_TRANSFER_CAPABILITY,
  type TransferOwner,
  transferOwnerOf,
  type TransferMove,
} from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { toHostOperationError, type HostError } from "../../effect/host-errors";
import { withRunner } from "../../ports/runner-registry-port";
import { problem } from "./transfer-problem";
import { otherWorktreeOwners, settings } from "./transfer-worktree";
import { settleSourceFolder } from "./transfer-folder";
import type { TransferDependencies } from "./transfer-dependencies";
const failed = (cause: unknown) => toHostOperationError(cause, "runner.transfer.cleanup");
export function createTransferRecovery(
  services: TransferDependencies,
  publish: (m: TransferOwner) => Effect.Effect<void, HostError>,
) {
  const { store, runners, peers } = services;
  const registry = runners.registry;
  const settle = (m: TransferMove) =>
    Effect.gen(function* () {
      if (!m.decision) return;
      const owner = transferOwnerOf(m),
        { workspaceId } = owner;
      const decision = m.decision;
      const order =
        decision === "committed"
          ? (["target", "source"] as const)
          : (["source", "target"] as const);
      for (const side of order) {
        const runnerId = side === "source" ? m.sourceRunnerId : m.targetRunnerId;
        if (!m.cleanup.some((c) => c.runnerId === runnerId)) continue;
        const result = yield* Effect.result(
          Effect.gen(function* () {
            const connection = yield* registry.resolve(
              { runnerId, workspaceId },
              RUNNER_TRANSFER_CAPABILITY,
            );
            const scope = { ...owner, moveId: m.moveId, side, decision };
            const inspect = yield* connection.link.runner.invoke("transfer.settle", scope);
            const removal = inspect.requiresRemoval;
            let reply = inspect;
            if (removal?.folder && m.kind === "workspace_session")
              reply = yield* settleSourceFolder(services, connection, m, removal.directory);
            else if (removal) {
              const { directory, branch, worktree } = removal;
              const files = services.worktreeFiles;
              const canonical = yield* withRunner(
                connection,
                files.resolveWorktreeRemovalPath(directory),
              );
              yield* withRunner(
                connection,
                services.worktreeGates.acquireWorktreeLifecycle([canonical]),
              );
              const stages =
                side === "source" && worktree
                  ? (["hooks", "remove"] as const)
                  : (["remove"] as const);
              for (const stage of stages) {
                const config = yield* settings(services, connection, workspaceId);
                const protectedBranch = config.defaultTargetBranch.branch;
                const changed =
                  canonical !==
                  (yield* withRunner(connection, files.resolveWorktreeRemovalPath(directory)));
                if (
                  changed ||
                  branch === protectedBranch ||
                  (yield* otherWorktreeOwners(services, connection, owner, directory, false))
                ) {
                  return {
                    remaining: [
                      ...(worktree ? ["worktree"] : []),
                      ...(branch ? ["branch"] : []),
                      "temporary Git data",
                    ],
                    problem: problem(
                      runnerId,
                      changed
                        ? "The worktree path changed."
                        : branch === protectedBranch
                          ? "The branch is protected."
                          : "Another workspace, task or chat uses this worktree.",
                      "Check ownership and branch protection before retrying cleanup.",
                    ),
                  };
                }
                reply = yield* connection.link.runner.invoke("transfer.settle", {
                  ...scope,
                  removal: {
                    directory,
                    stage,
                    repoPath: config.repoPath,
                    protectedBranch,
                    beforeWorktreeRemoval: config.hooks.beforeWorktreeRemoval,
                    environment: config.environment,
                  },
                });
                if (reply.failure) break;
              }
            }
            if (!reply.failure && !reply.remaining.length) return null;
            return {
              remaining: reply.remaining,
              problem: problem(
                runnerId,
                reply.failure?.message ?? "The runner still has items to remove.",
                "Check these items and retry cleanup.",
              ),
            };
          }),
        );
        const status = Result.isFailure(result)
          ? {
              remaining: m.cleanup.find((item) => item.runnerId === runnerId)!.remaining,
              problem: problem(
                runnerId,
                "The server could not confirm cleanup on the " + side + " runner.",
                "Check the connection and workspace checkout, then retry cleanup.",
              ),
            }
          : result.success;
        yield* store.acknowledge(m, side, status);
        yield* publish(m);
      }
    });
  const cleanup = (move: TransferMove) =>
    Effect.scoped(
      Effect.gen(function* () {
        if (!(yield* peers.tryGuard(["transfer.cleanup", move.moveId]))) return;
        const saved = (yield* store.list(move.workspaceId)).find((m) => m.moveId === move.moveId);
        if (saved?.decision) yield* settle(saved);
      }),
    );
  const recover = (runnerId?: string) =>
    Effect.gen(function* () {
      for (let m of yield* store.list()) {
        if (runnerId && !m.cleanup.some((c) => c.runnerId === runnerId)) continue;
        if (!m.decision && (yield* peers.isGuardHeld(["transfer", m.moveId]))) continue;
        if (!m.decision)
          m = yield* store.rollback(
            m,
            "failed",
            problem(m.phase, "The server restarted.", "Review and retry the move."),
          );
        if (m.cleanup.length) services.runBackground(cleanup(m).pipe(Effect.mapError(failed)));
      }
    }).pipe(Effect.mapError(failed));
  return { recover, cleanup };
}
