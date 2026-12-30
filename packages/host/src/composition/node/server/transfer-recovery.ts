import {
  RUNNER_TRANSFER_CAPABILITY,
  type TransferOwner,
  transferOwnerOf,
  type TransferMove,
} from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { toHostOperationError, type HostError } from "../../../effect/host-errors";
import { withRunner } from "../../../ports/runner-registry-port";
import { otherWorktreeOwners, problem, settings } from "./transfer-review";
import type { NodeServerServices } from "./node-server-handlers";
const failed = (cause: unknown) => toHostOperationError(cause, "runner.transfer.cleanup");
export function createTransferRecovery(
  services: NodeServerServices,
  publish: (m: TransferOwner) => Effect.Effect<void, HostError>,
) {
  const {
    assets: { transfers: store },
    messageDelivery: queues,
    ports,
  } = services;
  const registry = ports.runners.registry;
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
            if (removal) {
              const { directory, branch, worktree } = removal;
              const files = ports.runner.worktreeFiles;
              const canonical = yield* withRunner(
                connection,
                files.resolveWorktreeRemovalPath(directory),
              );
              yield* withRunner(
                connection,
                ports.runner.runtimes.worktreeGates.acquireWorktreeLifecycle([canonical]),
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
        if (!(yield* ports.peers.tryGuard(["transfer.cleanup", move.moveId]))) return;
        const saved = (yield* store.list(move.workspaceId)).find((m) => m.moveId === move.moveId);
        if (saved?.decision) yield* settle(saved);
      }),
    );
  const recover = (runnerId?: string) =>
    Effect.gen(function* () {
      for (let m of yield* store.list()) {
        if (runnerId && !m.cleanup.some((c) => c.runnerId === runnerId)) continue;
        if (!m.decision && (yield* ports.peers.isGuardHeld(["transfer", m.moveId]))) continue;
        if (!m.decision)
          m = yield* store.decide({
            ...m,
            decision: "failed",
            problem: problem(m.phase, "The server restarted.", "Review and retry the move."),
          });
        if (m.cleanup.length) queues.runBackground(cleanup(m).pipe(Effect.mapError(failed)));
      }
    });
  type Recover = ReturnType<
    typeof import("./node-runner-recovery").createNodeRunnerRecovery
  >["recover"];
  const withRecovery =
    (resume: Recover): Recover =>
    (connection, flush) =>
      resume(connection, flush).pipe(
        Effect.andThen(recover(connection.authority.runnerId)),
        Effect.mapError(failed),
      );
  return { recover, cleanup, withRecovery };
}
