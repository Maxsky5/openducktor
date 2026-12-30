import { transferAttachmentKey } from "../../../domain/transfer-attachment";
import { transferOwnerKey, transferOwnerOf } from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Deferred, Effect } from "effect";
import { runPreparation } from "../../../adapters/runner-link/server-side/remote-worktree-start";
import { toHostOperationError } from "../../../effect/host-errors";
import type { SerialGate } from "../../../effect/serial-gate";
import { relayTransferItem } from "../../../interface/runner-link/server/transfer-relay";
import { withRunner } from "../../../ports/runner-registry-port";
import type { NodeServerServices } from "./node-server-handlers";
import { transferActivity } from "./transfer-activity";
import { type Active, launchFiles } from "./transfer-admission";
import { createTransferInventory } from "./transfer-inventory";
import { invalid, nativeOf, otherWorktreeOwners, reviewTransfer } from "./transfer-review";

export function transferTarget({ move, review: { review } }: Active, ref: Active["refs"][number]) {
  const profile = review.choices.find((p) => p.sourceProfileId === ref.runtimeProfileId)!;
  return {
    ...ref,
    runnerId: move.targetRunnerId,
    workingDirectory: review.worktree!.targetDirectory,
    runtimeProfileId: profile.selectedId!,
  };
}

export function createTransferCopy(
  services: NodeServerServices,
  active: Active,
  current: Active["review"],
  gate: SerialGate,
) {
  const {
    assets: { transfers: store },
    messageDelivery: queues,
    ports,
  } = services;
  const registry = ports.runners.registry;
  const { move, input } = active;
  const { workspaceId, moveId } = move;
  const owner = transferOwnerOf(move);
  const { source, target } = active.review.ready;
  const { review, family } = current;
  const { destination, inspection, config } = current.ready;
  const worktree = review.worktree!;
  const start = { ...owner, moveId, side: "source" as const };
  const end = { ...owner, moveId, side: "target" as const };
  const sessions = inspection.sessions.map(nativeOf);

  const prepareWorktree = Effect.gen(function* () {
    const terminals = ports.runner.workspaceTools.terminals;
    yield* withRunner(
      source,
      owner.kind === "task"
        ? terminals.acquireTaskCleanup({ workspaceId, taskIds: [owner.taskId] }).pipe(Effect.asVoid)
        : Effect.forEach(
            family.ids,
            (sessionId) => terminals.acquireWorkspaceSessionCleanup({ workspaceId, sessionId }),
            { discard: true },
          ),
    );
    if (transferActivity(services, active).items.length)
      return yield* invalid("Active work resumed before capture. Review the move again.");
    const git = yield* source.link.runner.invoke("transfer.capture", {
      ...start,
      tips: destination.tips,
      ...(family.sourceTarget && { sourceTarget: family.sourceTarget }),
      sessions,
      worktree,
    });
    yield* relayTransferItem(owner, moveId, source.link, target.link, { kind: "pack", git });
    const profiles = review.choices.map((p) => ({
      kind: p.kind,
      sourceProfileId: p.sourceProfileId,
      targetProfileId: p.selectedId!,
    }));
    yield* runPreparation(target.link.runner, "transfer.prepare", (onEvent) =>
      target.link.runner
        .invoke(
          "transfer.prepare",
          {
            ...end,
            profiles,
            worktree,
            repoPath: config.repoPath,
            copyPaths: config.worktreeCopyPaths,
            actions: config.actions,
            environment: config.environment,
          },
          { onEvent },
        )
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "runner.transfer"))),
    );
  });

  const verifyReadiness = Effect.gen(function* () {
    if (
      worktree.removeSourceWorktree &&
      (yield* otherWorktreeOwners(services, source, owner, worktree.sourceDirectory, true))
    )
      return yield* invalid("Another task or chat now uses the folder. Review cleanup again.");
    for (const [connection, scope] of [
      [target, end],
      [source, start],
    ] as const) {
      const ready = yield* connection.link.runner.invoke("transfer.ready", scope);
      yield* connection.link.awaitJournalApplied(ready.cursor);
    }
  });

  const switchOwner = (updatedFamily: Active["review"]["family"], paths: Map<string, string>) =>
    gate.run(
      transferOwnerKey(owner),
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (
            Deferred.isDoneUnsafe(active.cancel) ||
            !registry.isCurrent(source) ||
            !registry.isCurrent(target)
          )
            return yield* invalid("The move was cancelled or a runner disconnected.");
          if (transferActivity(services, active).items.length)
            return yield* invalid("Active work resumed. Review the move again.");
          if (launchFiles(active).length) return;
          const saved = yield* store.decide(
            { ...move, decision: "committed" },
            {
              review,
              expected: updatedFamily,
              native: sessions,
              paths,
            },
          );
          Object.assign(move, saved);
          for (const ref of active.refs) {
            queues.moveQueue(ref, transferTarget(active, ref), paths);
          }
        }),
      ),
    );

  const moveSessionsAndSwitchOwner = Effect.gen(function* () {
    const final = yield* reviewTransfer(services, input, worktree.targetDirectory);
    if (
      !final.ready ||
      final.review.blockers.length ||
      final.ready.inspection.active.length ||
      final.review.worktree?.removeSourceWorktree !== worktree.removeSourceWorktree ||
      JSON.stringify(final.review.models) !== JSON.stringify(review.models)
    )
      return yield* invalid(
        final.review.blockers[0]?.cause ?? "The selected models changed. Review the move again.",
      );
    const { paths, copyParts } = createTransferInventory(active);
    let offset = yield* copyParts(final.family.files, 0);
    // Finish submissions already admitted on the source. Later ones wait for the decision.
    active.switching = true;
    for (const done of active.submissions) yield* Deferred.await(done);
    const commit = queues.withQueueGates(
      active.refs.map(agentSessionRefKey),
      Effect.gen(function* () {
        const latest = yield* store.family(owner);
        const remaining = latest.files.filter(
          (k) =>
            k.kind === "queue" && !paths.has(transferAttachmentKey(k.submissionId, k.basename)),
        );
        if (remaining.length) offset = yield* copyParts(remaining, offset);
        const updatedFamily = {
          ...final.family,
          saved: latest.saved,
          messages: latest.messages,
          files: latest.files,
        };
        while (!move.decision) {
          const late = launchFiles(active);
          if (late.length) offset = yield* copyParts(late, offset);
          yield* verifyReadiness;
          yield* switchOwner(updatedFamily, paths);
        }
      }),
    );
    if (owner.kind === "task") yield* commit;
    else
      yield* services.workspaceSessions.operationGate.run(
        owner,
        services.workspaceSessions.sessionTitleGate.run(owner, commit),
      );
  });

  const publishOwner = Effect.gen(function* () {
    if (owner.kind === "task") {
      const placement = { workspaceId, taskId: owner.taskId, runnerId: move.targetRunnerId };
      yield* services.taskSessions.taskPlacement.publish(placement);
      yield* ports.peers.notify({ ...placement, type: "placement" });
    } else
      for (const sessionId of family.ids) {
        const session = yield* services.workspaceSessions.store.get({
          workspaceId,
          sessionId,
        });
        yield* services.workspaceSessions.publishUpdated(workspaceId, session);
      }
  });
  return { prepareWorktree, moveSessionsAndSwitchOwner, publishOwner };
}
