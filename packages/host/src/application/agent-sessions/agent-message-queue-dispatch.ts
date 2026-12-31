import { isRunnerUnavailable } from "../runners/runner-failure";
import type { AgentSessionSendOptions } from "../../ports/agent-session-live-adapter-port";
import type { AgentMessageDeliveryDependencies } from "./agent-message-delivery-service";
import { messageSteeringBlock } from "./agent-message-steering";
import { agentSessionRefKey, isQueuedDeliveryStarted } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError, HostValidationError } from "../../effect/host-errors";
import {
  actionError,
  findEntry,
  markAcceptanceUnknown,
  removeEntry,
  snapshotOf,
  transitionEntry,
  SESSION_LEFT_RUNTIME_REASON,
  type MessageQueue,
  type QueueEntry,
} from "./agent-message-queue-model";
import {
  blockedOnInputError,
  type createSessionConditions,
} from "./agent-message-session-conditions";
import type { createQueueRegistry } from "./agent-message-queue-registry";
import type { createQueuePauses } from "./agent-message-queue-pauses";
import type { createQueuePersistence } from "./agent-message-queue-persistence";
import {
  endsWithoutTurn,
  UncommittedReceiptError,
  type SendOutcome,
  sendOutcome,
  reconcileAcceptedOutcome,
} from "./agent-message-send-outcome";
import type { AgentSessionSendContent } from "./agent-session-operation-policy";

type SteerOutcome = SendOutcome | { readonly kind: "blocked"; readonly error: HostValidationError };

const pausedDeliveryError = () =>
  actionError("Queue delivery was paused. Review the queue before resuming.");

const deliveryFailureDetail = (error: HostError) =>
  error.message.trim() || "The queued message could not be delivered.";

const captureDeliveryGuard = (
  queue: MessageQueue,
  moving: AgentMessageDeliveryDependencies["moving"],
) => {
  const { pauseHold: hold, runnerGeneration } = queue;
  const isCurrent = () =>
    !moving?.(queue.key) &&
    queue.runnerGeneration === runnerGeneration &&
    queue.pauseHold === hold &&
    !hold?.blocksDelivery;
  const assertCurrent = () => {
    if (!isCurrent()) throw pausedDeliveryError();
  };
  return { isCurrent, assertCurrent };
};

export const createQueuedMessageDispatch = ({
  dependencies,
  registry,
  conditions,
  persistence,
  observePause,
}: {
  dependencies: AgentMessageDeliveryDependencies;
  registry: ReturnType<typeof createQueueRegistry>;
  conditions: ReturnType<typeof createSessionConditions>;
  persistence: ReturnType<typeof createQueuePersistence>;
  observePause: ReturnType<typeof createQueuePauses>["observePause"];
}) => {
  const { mutate } = persistence;
  const { publish, forgetIfUnused } = registry;

  const steer = (
    content: AgentSessionSendContent,
    options?: AgentSessionSendOptions,
  ): Effect.Effect<SteerOutcome> =>
    Effect.gen(function* () {
      const blocked = yield* messageSteeringBlock(content, dependencies.steeringAvailability);
      const key = agentSessionRefKey(content);
      if (dependencies.moving?.(key))
        return { kind: "blocked", error: pausedDeliveryError() } as const;
      const working = conditions.isWorking(key);
      if (working && blocked) return { kind: "blocked", error: blocked } as const;
      return yield* sendOutcome(
        dependencies.send({ ...content, delivery: working ? "steer" : "new_turn" }, options),
      );
    }).pipe(Effect.catch((error) => Effect.succeed({ kind: "refused", error } as const)));

  /** The recovery of a lost runner releases the queue again. Any other failure shows its cause. */
  const pauseFailedRelease = (queue: MessageQueue, failure: HostError) =>
    Effect.suspend(() => {
      if (isRunnerUnavailable(failure, queue.target.runnerId)) return Effect.void;
      dependencies.persistence.onBackgroundFailure(failure);
      return observePause(queue.target, {
        cause: "delivery_failed",
        detail: deliveryFailureDetail(failure),
      });
    });

  const release = (queue: MessageQueue): void => {
    if (dependencies.isClosing?.() || !conditions.canDeliver(queue.key)) return;
    if (queue.sendingNewTurn || queue.queuedSteerInFlight) {
      queue.checkAfterSend = true;
      return;
    }
    dependencies.runInBackground(
      Effect.suspend(() =>
        dependencies.persistence
          .onRunner(queue.target.runnerId, drain(queue.key))
          .pipe(Effect.catch((failure) => pauseFailedRelease(queue, failure))),
      ),
    );
  };

  const settle = (queue: MessageQueue, drainAgain = false) => {
    forgetIfUnused(queue);
    if (drainAgain || queue.checkAfterSend) release(queue);
    delete queue.checkAfterSend;
  };

  const failEntry = (
    queue: MessageQueue,
    entry: QueueEntry,
    outcome: Exclude<SendOutcome, { kind: "accepted" | "accepted_then_failed" }>,
  ): void => {
    if (outcome.kind === "unknown") {
      markAcceptanceUnknown(entry, outcome.messageId);
      queue.pause ??= { cause: "acceptance_unknown" };
      return;
    }
    const detail = deliveryFailureDetail(outcome.error);
    entry.state = "queued";
    entry.error = detail;
    queue.pause ??= { cause: "delivery_failed", detail };
  };

  const prepareDelivery = (
    queue: MessageQueue,
    submissionId: string,
    state: "sending" | "steering",
    isCurrent: () => boolean,
  ) =>
    mutate(queue, (draft) =>
      Effect.gen(function* () {
        const { entry } = yield* findEntry(draft, submissionId);
        yield* transitionEntry(entry, ["queued"], () => {});
        if (!isCurrent()) return null;
        const result = yield* Effect.result(persistence.materialize(queue, entry.content));
        if (!isCurrent()) return null;
        if (result._tag === "Failure") {
          const failure = result.failure;
          if (isRunnerUnavailable(failure, queue.target.runnerId))
            return yield* Effect.fail(failure);
          const missing = yield* persistence.unavailable(queue, entry.content.parts);
          if (!isCurrent()) return null;
          const detail = deliveryFailureDetail(failure);
          entry.error = detail;
          entry.unavailableAttachmentIds = missing;
          draft.pause ??= {
            cause: state === "sending" ? "delivery_failed" : "steer_failed",
            detail,
          };
          return { failure };
        }
        if (state === "sending" && (draft.pause !== null || !conditions.canDeliver(queue.key)))
          return null;
        if (
          state === "steering" &&
          (conditions.isDetached(queue.key) || conditions.isBlockedOnInput(queue.key))
        )
          return null;
        entry.state = state;
        delete entry.error;
        delete entry.unavailableAttachmentIds;
        return result.success;
      }),
    ).pipe(
      Effect.tap((value) =>
        Effect.sync(() => {
          if (value && "failure" in value) publish(queue);
        }),
      ),
    );

  const settleEntry = (
    queue: MessageQueue,
    submissionId: string,
    outcome: SteerOutcome,
    steering: boolean,
  ) =>
    mutate(queue, (draft) =>
      Effect.sync(() => {
        const entry = draft.entries.find((candidate) => candidate.submissionId === submissionId);
        if (!entry || outcome.kind === "accepted_then_failed") {
          if (
            entry &&
            outcome.kind === "accepted_then_failed" &&
            outcome.error instanceof UncommittedReceiptError
          )
            markAcceptanceUnknown(entry, outcome.error.failure.acceptedMessage.messageId);
          else if (entry) removeEntry(draft, entry);
          if (outcome.kind !== "accepted" && outcome.kind !== "blocked")
            draft.pause ??= { cause: "accepted_then_failed", detail: outcome.error.message };
        } else if (outcome.kind === "accepted") removeEntry(draft, entry);
        else if (
          outcome.kind === "blocked" ||
          (!steering && outcome.kind === "busy") ||
          (outcome.kind === "refused" && isRunnerUnavailable(outcome.error, queue.target.runnerId))
        )
          entry.state = "queued";
        else {
          failEntry(draft, entry, outcome);
          if (steering && draft.pause?.cause === "delivery_failed")
            draft.pause = { cause: "steer_failed", detail: draft.pause.detail };
        }
      }),
    );

  const drain = (sessionKey: string): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const queue = registry.find(sessionKey);
      if (
        !queue ||
        queue.pause !== null ||
        queue.pauseHold?.blocksDelivery ||
        queue.sendingNewTurn ||
        queue.queuedSteerInFlight ||
        queue.entries.some(isQueuedDeliveryStarted) ||
        dependencies.isClosing?.()
      )
        return;
      const head = queue.entries[0];
      if (!head || head.state !== "queued" || !conditions.canDeliver(sessionKey)) return;
      const { isCurrent, assertCurrent } = captureDeliveryGuard(queue, dependencies.moving);
      queue.sendingNewTurn = true;
      let drainAgain = false;
      yield* Effect.gen(function* () {
        if (!conditions.isLastTurnConfirmed(sessionKey)) {
          const last = yield* Effect.result(dependencies.persistence.checkRelease(queue.target));
          if (!isCurrent() || queue.entries[0]?.submissionId !== head.submissionId) return;
          // A completion that arrived during the check needs no saved proof.
          if (!conditions.isLastTurnConfirmed(sessionKey)) {
            if (last._tag === "Failure") return yield* pauseFailedRelease(queue, last.failure);
            if (last.success === "unfinished")
              yield* observePause(queue.target, { cause: "turn_interrupted" });
            if (last.success !== "completed") return;
            conditions.confirmLastTurn(sessionKey);
          }
        }
        const content = yield* prepareDelivery(queue, head.submissionId, "sending", isCurrent);
        if (!content || "failure" in content) return;
        publish(queue);
        const sent = yield* sendOutcome(
          Effect.suspend(() =>
            isCurrent()
              ? dependencies.send({ ...content, delivery: "new_turn" }, { assertCurrent })
              : pausedDeliveryError(),
          ),
        );
        const outcome = reconcileAcceptedOutcome(sent);
        if (registry.find(queue.key) !== queue) return;
        const settlement =
          outcome.kind === "refused" && !isCurrent()
            ? { kind: "blocked" as const, error: pausedDeliveryError() }
            : outcome;
        yield* settleEntry(queue, head.submissionId, settlement, false);
        drainAgain = outcome.kind === "accepted" && endsWithoutTurn(content.parts, outcome);
        publish(queue);
      }).pipe(
        Effect.catch((failure) =>
          isRunnerUnavailable(failure, queue.target.runnerId)
            ? Effect.void
            : persistence.holdAfterWriteFailure(queue, failure),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            queue.sendingNewTurn = false;
            if (registry.find(queue.key) === queue) settle(queue, drainAgain);
          }),
        ),
      );
    });

  const steerEntry = (queue: MessageQueue, entry: QueueEntry) =>
    Effect.gen(function* () {
      if (conditions.isBlockedOnInput(queue.key)) return yield* blockedOnInputError();
      if (dependencies.moving?.(queue.key))
        return yield* actionError("Wait for the move to finish before steering.");
      if (dependencies.subagents?.holdSteer(queue.key))
        return yield* actionError(
          "Wait for the first prompt and outstanding subagent results before steering.",
        );
      if (conditions.isDetached(queue.key)) return yield* actionError(SESSION_LEFT_RUNTIME_REASON);
      const { isCurrent, assertCurrent } = captureDeliveryGuard(queue, dependencies.moving);
      yield* dependencies.prepareQueueResume(entry.content);
      const content = yield* prepareDelivery(queue, entry.submissionId, "steering", isCurrent);
      if (content && "failure" in content) return yield* Effect.fail(content.failure);
      if (!content && !isCurrent()) return yield* pausedDeliveryError();
      if (!content)
        return yield* conditions.isDetached(queue.key)
          ? actionError(SESSION_LEFT_RUNTIME_REASON)
          : blockedOnInputError();
      queue.queuedSteerInFlight = true;
      return yield* Effect.gen(function* () {
        publish(queue);
        const sent = isCurrent()
          ? yield* steer(content, { assertCurrent })
          : { kind: "blocked" as const, error: pausedDeliveryError() };
        const reconciled = sent.kind === "blocked" ? sent : reconcileAcceptedOutcome(sent);
        const outcome =
          reconciled.kind === "refused" && !isCurrent()
            ? { kind: "blocked" as const, error: pausedDeliveryError() }
            : reconciled;
        if (registry.find(queue.key) === queue) {
          yield* settleEntry(queue, entry.submissionId, outcome, true).pipe(
            Effect.tapError((failure) => persistence.holdAfterWriteFailure(queue, failure)),
          );
          queue.queuedSteerInFlight = false;
          publish(queue);
          settle(queue);
        }
        if (outcome.kind !== "accepted") return yield* Effect.fail(outcome.error);
        return { queue: snapshotOf(queue), acceptedMessage: outcome.acceptedMessage };
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            queue.queuedSteerInFlight = false;
            forgetIfUnused(queue);
          }),
        ),
      );
    });

  return { release, settle, steer, steerEntry };
};
