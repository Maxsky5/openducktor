import { completeTransfer } from "./transfer-completion";
import {
  type TransferMove,
  type TransferStartInput,
  transferOwnerKey,
  transferOwnerOf,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Cause, Deferred, Effect, Exit, Result, Scope } from "effect";
import { placementGuardKey } from "../tasks/worktrees/task-placement";
import { errorMessage, HostValidationError, toHostOperationError } from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import { withRunner } from "../../ports/runner-registry-port";
import type { RunnerTransferPort } from "../../ports/runner-transfer-port";
import type { TransferDependencies } from "./transfer-dependencies";
import { transferActivity, transferEvents, liveTransferActivity } from "./transfer-activity";
import { type Active, createTransferAdmission } from "./transfer-admission";
import { verifyChildQueues } from "./transfer-child-queues";
import { createTransferCopy, transferTarget } from "./transfer-copy";
import { createTransferProgress } from "./transfer-progress";
import { createTransferRecovery } from "./transfer-recovery";
import { invalid, problem } from "./transfer-problem";
import { isReadyReview, type ReadyReview, reviewTransfer } from "./transfer-review";

const failed = (cause: unknown) => toHostOperationError(cause, "runner.transfer");

function createActiveTransfer(input: TransferStartInput, result: ReadyReview): Active {
  const { review, ready } = result;
  const move: TransferMove = {
    ...review.owner,
    sourceRunnerId: review.sourceRunnerId,
    targetRunnerId: input.targetRunnerId,
    moveId: crypto.randomUUID(),
    phase: "waiting",
    decision: null,
    problem: null,
    childSessionIds: result.family.ids,
    active: ready.inspection.active,
    held: [],
    cleanup: [],
  };
  const refs = ready.inspection.sessions.map((session) => ({
    runnerId: move.sourceRunnerId,
    workspaceId: move.workspaceId,
    runtimeKind: session.kind,
    runtimeProfileId: session.profileId,
    externalSessionId: session.id,
    workingDirectory: ready.inspection.directory,
  }));
  const done = Deferred.makeUnsafe<void>();
  return {
    move,
    input,
    review: result,
    refs,
    launches: new Map(),
    cancelStarts: new Map(),
    files: new Map(),
    cancel: Deferred.makeUnsafe(),
    done,
    tail: done,
    inserted: new Set(),
    submissions: new Set(),
    switching: false,
  };
}

export function createRunnerTransfers(services: TransferDependencies) {
  const { store, queues, eventBus, runners, peers } = services;
  const registry = runners.registry;
  const running = new Map<string, Active>();
  const gate = createSerialGate();
  const { read, publish, publishDecision } = createTransferProgress(services, running);
  const { cleanup, recover } = createTransferRecovery(services, publish);

  const waitForIdle = (active: Active) =>
    Effect.gen(function* () {
      const { move, input } = active;
      const owner = transferOwnerOf(move);
      const { source, target } = active.review.ready;
      yield* withRunner(source, verifyChildQueues(queues, active.review, active.refs));
      const events = transferEvents(active);
      while (true) {
        const changed = Deferred.makeUnsafe<void>();
        const signal = () => Deferred.doneUnsafe(changed, Exit.void);
        const unsubscribe = [
          eventBus.subscribe("openducktor://session-startup-progress", ({ payload }) => {
            if (payload.workspaceId === move.workspaceId && events.owns(payload.scope)) signal();
          }),
          eventBus.subscribe("openducktor://workspace-session-updated", ({ payload }) => {
            if (
              payload.workspaceId === move.workspaceId &&
              events.owns({ sessionId: payload.session.id })
            )
              signal();
          }),
          eventBus.subscribe("openducktor://agent-session-live-event", ({ payload }) => {
            if (events.relevant(payload)) signal();
          }),
          eventBus.subscribe("openducktor://runners-changed", () => {
            if (!registry.isCurrent(source) || !registry.isCurrent(target)) signal();
          }),
        ];
        try {
          const activity = transferActivity(services, active);
          const priorStarts = earlierStarts(active);
          if (!activity.items.length)
            for (const start of priorStarts)
              activity.items.push({
                itemId: start.id,
                label: "Waiting for a session start to finish.",
              });
          if (!registry.isCurrent(source) || !registry.isCurrent(target))
            return yield* invalid("A runner disconnected. Reconnect and review the move again.");
          const work = yield* liveTransferActivity(services, active);
          const errors = new Map(move.active.map((item) => [item.itemId, item.error]));
          move.active = [...work, ...activity.items].map((item) => ({
            ...item,
            error: errors.get(item.itemId),
          }));
          move.held = [
            ...move.held.filter((i) => i.kind === "launch"),
            ...queues
              .listQueues({ runnerId: move.sourceRunnerId, workspaceId: move.workspaceId })
              .filter((queue) => events.includes(queue.target))
              .flatMap((queue) => queue.entries)
              .map(({ submissionId }) => ({
                kind: "message" as const,
                id: submissionId,
                label: submissionId,
                reason: "Waiting for the runner move.",
              })),
          ];
          if (!move.active.length) {
            const current = yield* reviewTransfer(services, input);
            if (
              !isReadyReview(current) ||
              current.review.reviewKey !== input.reviewKey ||
              !registry.isCurrent(source) ||
              !registry.isCurrent(target)
            )
              return yield* invalid(
                current.review.blockers[0]?.cause ??
                  "The reviewed runner, model or worktree changed. Review the move again.",
              );
            move.active = current.ready.inspection.active;
            if (!move.active.length) {
              if (owner.kind !== "task" || (yield* peers.tryGuard(placementGuardKey(owner))))
                return current;
              move.active.push({
                itemId: "placement",
                label: "Waiting for the task start to finish.",
              });
            }
          }
          yield* publish(move);
          yield* Effect.raceAll([
            Deferred.await(changed),
            activity.wait,
            ...priorStarts.map((start) => Deferred.await(start.done)),
          ]);
        } finally {
          for (const off of unsubscribe) off();
        }
      }
    });

  const execute = (active: Active) =>
    Effect.scoped(
      Effect.gen(function* () {
        const current = yield* waitForIdle(active);
        const { prepareDestination, moveSessionsAndSwitchOwner } = createTransferCopy(
          services,
          active,
          current,
          gate,
        );
        active.move.phase = "preparing";
        yield* drainWrites(active);
        yield* store.advance(active.move);
        yield* publish(active.move);
        yield* prepareDestination;
        active.move.phase = "moving";
        yield* store.advance(active.move);
        yield* publish(active.move);
        yield* moveSessionsAndSwitchOwner;
      }),
    );

  const publishOwner = ({ move, review }: Active) =>
    Effect.gen(function* () {
      const { workspaceId } = move;
      if (move.kind === "task") {
        const placement = { workspaceId, taskId: move.taskId, runnerId: move.targetRunnerId };
        yield* services.taskPlacement.publish(placement);
        yield* peers.notify({ ...placement, type: "placement" });
      } else {
        for (const sessionId of review.family.ids) {
          const session = yield* services.workspaceSessions.store.get({ workspaceId, sessionId });
          yield* services.workspaceSessions.publishUpdated(workspaceId, session);
        }
      }
    });

  const attachRecipients = (active: Active, recipients: Active["refs"]) =>
    Effect.gen(function* () {
      const { move } = active;
      services.subagents.moveSessions(
        new Map(active.refs.map((ref, i) => [agentSessionRefKey(ref), recipients[i]!])),
      );
      const scope = { workspaceId: move.workspaceId, runnerId: move.targetRunnerId };
      yield* withRunner(
        active.review.ready.target,
        Effect.gen(function* () {
          yield* services.live.refresh(scope);
          yield* services.awaitJournal();
          if (!recipients.length) return;
          const roots = yield* services.workspaceSessions.readSessionRootRefs(scope);
          const targets = new Map(
            queues.listQueues(scope).map(({ target }) => [agentSessionRefKey(target), target]),
          );
          for (const root of roots) targets.set(agentSessionRefKey(root), root);
          // The queue observes attachment only after resume installs the runtime controls.
          const failures: string[] = [];
          for (const ref of recipients) {
            const target = targets.get(agentSessionRefKey(ref));
            if (!target) continue;
            const resumed = yield* Effect.result(
              services.commands.resumeSession({
                ...ref,
                sessionScope: target.sessionScope,
                resumeMode: "reattach",
              }),
            );
            if (Result.isFailure(resumed))
              failures.push(ref.externalSessionId + ": " + errorMessage(resumed.failure));
          }
          if (failures.length) return yield* invalid(failures.join("\n"));
        }),
      );
    });

  const releaseHeldWork = (active: Active, recipients: Active["refs"]) =>
    Effect.gen(function* () {
      Deferred.doneUnsafe(active.done, Exit.void);
      yield* Deferred.await(active.tail);
      for (const ref of active.refs) {
        const key = agentSessionRefKey(ref);
        queues.clearTransferHold(key);
        queues.forgetChild(key);
      }
      for (const ref of recipients) {
        queues.clearTransferHold(agentSessionRefKey(ref));
        queues.releaseQueue(ref);
        services.subagents.releaseNotices(ref);
      }
      running.delete(active.move.moveId);
    });

  const worker = (active: Active) =>
    Effect.gen(function* () {
      const { move } = active;
      const outcome = yield* Effect.exit(
        Effect.raceFirst(
          execute(active),
          Deferred.await(active.cancel).pipe(
            Effect.andThen(Effect.fail(invalid("Move cancelled."))),
          ),
        ),
      );
      if (!move.decision) {
        const cancelled = Deferred.isDoneUnsafe(active.cancel);
        const reason = Exit.isFailure(outcome)
          ? errorMessage(Cause.squash(outcome.cause))
          : "The move did not finish.";
        const failure = problem(
          move.phase,
          cancelled ? "Move cancelled." : "The move failed during " + move.phase + ".",
          "Review the runner and retry.",
        );
        const persisted = (yield* store.list(move.workspaceId)).find(
          (row) => row.moveId === move.moveId,
        );
        if (persisted?.decision) Object.assign(move, persisted);
        else {
          const saved = yield* store.rollback(move, cancelled ? "cancelled" : "failed", failure);
          Object.assign(move, saved, { problem: { ...failure, cause: reason } });
        }
      }
      if (move.decision === "committed" && Exit.isFailure(outcome))
        move.problem = problem("Session recovery", errorMessage(Cause.squash(outcome.cause)));
      const recipients =
        move.decision === "committed"
          ? active.refs.map((ref) => transferTarget(active, ref))
          : active.refs;
      for (const ref of recipients) queues.holdForTransfer(agentSessionRefKey(ref));
      yield* completeTransfer(move, {
        publishOwner: publishOwner(active),
        activate: attachRecipients(active, recipients),
        publishProgress: publishDecision(move),
        cleanup: cleanup(move),
        release: releaseHeldWork(active, recipients),
      });
    }).pipe(Effect.mapError(failed));

  const stopWork = (active: Active, itemId?: string) =>
    Effect.gen(function* () {
      const { move } = active;
      const selected = move.active.filter((item) => !itemId || item.itemId === itemId);
      if (!selected.length) return yield* invalid("This work has already finished.");
      for (const item of selected) {
        active.cancelStarts.get(item.itemId)?.();
        if (!item.session) continue;
        const result = yield* Effect.result(
          withRunner(active.review.ready.source, services.commands.stopSession(item.session)),
        );
        const live = move.active.find((current) => current.itemId === item.itemId);
        if (live) live.error = Result.isFailure(result) ? errorMessage(result.failure) : undefined;
      }
      yield* publish(move);
    });

  const port: RunnerTransferPort = {
    read,
    review: (input) => reviewTransfer(services, input).pipe(Effect.map((r) => r.review)),
    start: (input) => {
      const ownerKey = transferOwnerKey(input);
      return gate
        .run(
          ownerKey,
          Effect.gen(function* () {
            const existing = (yield* read(input)).moves.find(
              (m) => !m.decision && transferOwnerKey(m) === ownerKey,
            );
            if (existing) return existing;
            const result = yield* reviewTransfer(services, input);
            if (!isReadyReview(result) || result.review.reviewKey !== input.reviewKey)
              return yield* new HostValidationError({
                message: "The move changed. Review it again.",
                details: { review: result.review },
              });
            const active = createActiveTransfer(input, result);
            const { move, refs } = active;
            const lifetime = Scope.makeUnsafe();
            yield* Effect.gen(function* () {
              if (!(yield* peers.tryGuard(["transfer", move.moveId])))
                return yield* invalid("Another process is moving this work.");
              yield* store.begin(move);
            }).pipe(
              Scope.provide(lifetime),
              Effect.onError(() => Scope.close(lifetime, Exit.void)),
            );
            for (const ref of refs) queues.holdForTransfer(agentSessionRefKey(ref));
            running.set(move.moveId, active);
            services.runBackground(
              worker(active).pipe(Effect.ensuring(Scope.close(lifetime, Exit.void))),
            );
            yield* publish(move);
            return move;
          }),
        )
        .pipe(Effect.mapError(failed));
    },
    control: (input) =>
      Effect.gen(function* () {
        const move = (yield* read(input)).moves.find(
          (m) => m.moveId === input.moveId && transferOwnerKey(m) === transferOwnerKey(input),
        );
        if (!move) return yield* invalid("The move has ended. Refresh the session.");
        if (input.action === "retry_cleanup" && move.decision) {
          services.runBackground(cleanup(move).pipe(Effect.mapError(failed)));
          return move;
        }
        const active = running.get(move.moveId);
        if (!active || move.decision) return yield* invalid("This move has already finished.");
        if (input.action === "cancel") {
          yield* gate.run(transferOwnerKey(move), Deferred.succeed(active.cancel, undefined));
        } else if (input.action === "stop") {
          yield* stopWork(active, input.itemId);
        }
        return active.move;
      }).pipe(Effect.mapError(failed)),
  };
  const { guard, holdAutomatic, startSubagent, earlierStarts, drainWrites } =
    createTransferAdmission(services, gate, running, queues.listQueues, publish);
  return { port, guard, recover, holdAutomatic, startSubagent };
}
