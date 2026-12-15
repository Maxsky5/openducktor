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
import type { createQueuePersistence } from "./agent-message-queue-persistence";
import {
  endsWithoutTurn,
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

const captureDeliveryGuard = (queue: MessageQueue) => {
  const hold = queue.pauseHold;
  const isCurrent = () => queue.pauseHold === hold && !hold?.blocksDelivery;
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
}: {
  dependencies: AgentMessageDeliveryDependencies;
  registry: ReturnType<typeof createQueueRegistry>;
  conditions: ReturnType<typeof createSessionConditions>;
  persistence: ReturnType<typeof createQueuePersistence>;
}) => {
  const { mutate } = persistence;
  const { publish, forgetIfUnused } = registry;

  const steeringBlock = (content: AgentSessionSendContent) =>
    messageSteeringBlock(content, dependencies.steeringAvailability);

  const steer = (
    content: AgentSessionSendContent,
    options?: AgentSessionSendOptions,
  ): Effect.Effect<SteerOutcome> =>
    Effect.gen(function* () {
      const blocked = yield* steeringBlock(content);
      const working = conditions.isWorking(agentSessionRefKey(content));
      if (working && blocked) return { kind: "blocked", error: blocked } as const;
      return yield* sendOutcome(
        dependencies.send({ ...content, delivery: working ? "steer" : "new_turn" }, options),
      );
    }).pipe(Effect.catch((error) => Effect.succeed({ kind: "refused", error } as const)));

  const scheduleDrain = (sessionKey: string): void => {
    dependencies.runInBackground(Effect.suspend(() => drain(sessionKey)));
  };

  const release = (queue: MessageQueue): void => {
    if (!dependencies.isClosing?.() && conditions.canDeliver(queue.key)) scheduleDrain(queue.key);
  };

  const settle = (queue: MessageQueue, completedTurnsBefore: number, drainAgain = false): void => {
    forgetIfUnused(queue);
    if (drainAgain || queue.completedTurns !== completedTurnsBefore) scheduleDrain(queue.key);
  };

  const failEntry = (
    queue: MessageQueue,
    entry: QueueEntry,
    outcome: Exclude<SendOutcome, { kind: "accepted" | "accepted_then_failed" }>,
  ): void => {
    if (outcome.kind === "unknown") {
      markAcceptanceUnknown(entry, outcome.messageId);
      queue.pause = { cause: "acceptance_unknown" };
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
        const content = yield* persistence.materialize(queue, entry.content);
        if (!isCurrent()) return null;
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
        return content;
      }),
    ).pipe(
      // The entry keeps the failure and the queue pauses, so the caller only reports it. A failed
      // write of that pause fails this effect instead.
      Effect.catch((failure) =>
        mutate(queue, (draft) =>
          Effect.gen(function* () {
            const entry = draft.entries.find(
              (candidate) => candidate.submissionId === submissionId,
            );
            if (entry?.state !== "queued") return;
            const detail = deliveryFailureDetail(failure);
            entry.error = detail;
            entry.unavailableAttachmentIds = yield* persistence.unavailable(
              queue,
              entry.content.parts,
            );
            draft.pause ??= {
              cause: state === "sending" ? "delivery_failed" : "steer_failed",
              detail,
            };
          }),
        ).pipe(
          Effect.tap(() => Effect.sync(() => publish(queue))),
          Effect.as({ failure }),
        ),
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
          if (entry) removeEntry(draft, entry);
          if (outcome.kind !== "accepted" && outcome.kind !== "blocked")
            draft.pause ??= { cause: "accepted_then_failed", detail: outcome.error.message };
        } else if (outcome.kind === "accepted") removeEntry(draft, entry);
        else if (outcome.kind === "blocked" || (!steering && outcome.kind === "busy"))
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
      const { isCurrent, assertCurrent } = captureDeliveryGuard(queue);
      queue.sendingNewTurn = true;
      yield* Effect.gen(function* () {
        const completedTurns = queue.completedTurns;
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
        queue.sendingNewTurn = false;
        publish(queue);
        settle(
          queue,
          completedTurns,
          outcome.kind === "accepted" && endsWithoutTurn(content.parts, outcome),
        );
      }).pipe(
        Effect.catch((failure) => persistence.holdAfterWriteFailure(queue, failure)),
        Effect.ensuring(
          Effect.sync(() => {
            queue.sendingNewTurn = false;
            forgetIfUnused(queue);
          }),
        ),
      );
    });

  const steerEntry = (queue: MessageQueue, entry: QueueEntry) =>
    Effect.gen(function* () {
      if (conditions.isBlockedOnInput(queue.key)) return yield* blockedOnInputError();
      if (dependencies.subagents?.holdSteer(queue.key))
        return yield* actionError(
          "Wait for the first prompt and outstanding subagent results before steering.",
        );
      if (conditions.isDetached(queue.key)) return yield* actionError(SESSION_LEFT_RUNTIME_REASON);
      const { isCurrent, assertCurrent } = captureDeliveryGuard(queue);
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
        const completedTurns = queue.completedTurns;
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
          settle(queue, completedTurns);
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
