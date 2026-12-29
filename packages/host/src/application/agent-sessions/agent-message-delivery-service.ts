import { createQueueActions } from "./agent-message-queue-actions";
import { acceptanceFact } from "./agent-session-turn-recorder";
import { createSessionFactCommit } from "./session-fact-commit";
import { createQueuedMessageDispatch } from "./agent-message-queue-dispatch";
import {
  createQueuePersistence,
  type QueuePersistenceDependencies,
} from "./agent-message-queue-persistence";
import type { ClearedQueues } from "../../ports/session-message-queue-store-port";
import {
  createMessageQueueAdmission,
  type QueuedSubmissionCommit,
  type SubmitOptions,
} from "./agent-message-queue-admission";
import { omittedQueueSessions } from "./omitted-queue-sessions";
import { createSubmissionReservations } from "./submission-reservations";
import type {
  AcceptedAgentInput,
  AcceptedAgentUserMessage,
  AgentMessageQueueManageInput,
  AgentMessageQueueManageResult,
  AgentMessageQueueSnapshot,
  AgentMessageSubmitInput,
  AgentMessageSubmitResult,
  AgentSessionControlSendInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentMessageTarget,
  RuntimeKind,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import {
  type AgentDeliveryAvailability,
  agentSessionRefKey,
  isQueuedDeliveryStarted,
} from "@openducktor/core";
import { Effect } from "effect";
import { type HostError } from "../../effect/host-errors";
import type { SessionLaunchSendOptions } from "../../ports/session-launch-runtime-port";
import {
  contentOf,
  endPauseIfEmpty,
  findAcceptedEntry,
  type MessageQueue,
  removeAcceptedEntry,
  type SubmittedContent,
} from "./agent-message-queue-model";
import {
  blockedOnInputError,
  createSessionConditions,
  sessionChanges,
} from "./agent-message-session-conditions";
import { createQueueRegistry } from "./agent-message-queue-registry";
import { createQueuePauses } from "./agent-message-queue-pauses";
import {
  endsWithoutTurn,
  reconcileAcceptedOutcome,
  sendOutcome,
} from "./agent-message-send-outcome";
import type { AgentSessionSendContent } from "./agent-session-operation-policy";
import type { SubagentMessageDelivery } from "./subagent-message-delivery";

export type AgentMessageDeliveryDependencies = {
  readonly submissionFingerprint: (input: AgentMessageSubmitInput) => string;
  /** Checks the destination and prepares the owned message content. */
  readonly prepare: (
    content: AgentSessionSendContent,
  ) => Effect.Effect<AgentSessionSendContent, HostError>;
  readonly runOperation: <A, E>(
    target: AgentMessageTarget,
    effect: Effect.Effect<A, E>,
    submissionId?: string,
  ) => Effect.Effect<A, E | HostError>;
  readonly commitQueueResume: <A>(commit: () => A) => Effect.Effect<A, HostError>;
  readonly prepareQueueResume: (content: AgentSessionSendContent) => Effect.Effect<void, HostError>;
  /** Sends one message to its configured runtime session. */
  readonly send: (
    input: AgentSessionControlSendInput,
    options?: SessionLaunchSendOptions,
  ) => Effect.Effect<AcceptedAgentInput, HostError>;
  /** Tells if the runtime of this session can steer running work. */
  readonly steeringAvailability: (
    runtimeKind: RuntimeKind,
    ref?: AgentSessionLiveRef,
  ) => Effect.Effect<AgentDeliveryAvailability, HostError>;
  readonly publish: (envelope: AgentSessionLiveEnvelope) => void;
  /** Runs automatic delivery outside the caller. */
  readonly runInBackground: (effect: Effect.Effect<void, HostError>) => void;
  readonly persistence: QueuePersistenceDependencies;
  readonly isClosing?: () => boolean;
  readonly subagents?:
    | {
        /** Attaches a finished subagent again after the host released its session. */
        reopen: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
        hold: (key: string) => boolean;
        holdSteer: (key: string) => boolean;
        queueChanged: (ref: AgentSessionLiveRef, paused: boolean) => void;
      }
    | undefined;
  readonly isWorkspaceBlocked?: (workspaceId: string) => boolean;
  readonly runQueueMaintenance?: AgentMessageDeliveryDependencies["runOperation"];
  readonly now: () => string;
};

export type AgentMessageDeliveryService = {
  /** Options guard the first send and enqueue. Queued entries use the normal pause rules. */
  readonly submit: (
    input: AgentMessageSubmitInput,
    options?: SubmitOptions,
    queuedCommit?: QueuedSubmissionCommit,
  ) => Effect.Effect<AgentMessageSubmitResult, HostError>;
  readonly manage: (
    input: AgentMessageQueueManageInput,
  ) => Effect.Effect<AgentMessageQueueManageResult, HostError>;
  readonly commitFact: ReturnType<typeof createSessionFactCommit>;
  readonly recordReceipt: (
    target: AgentMessageTarget,
    accepted: AcceptedAgentUserMessage,
    side: Effect.Effect<void, HostError>,
  ) => Effect.Effect<void, HostError>;
  readonly matchingSubmission: (
    ref: AgentSessionLiveRef,
    message: Pick<AcceptedAgentUserMessage, "messageId" | "submissionId">,
  ) => SubmittedContent | undefined;
  /** Lists the queues of one workspace checkout for a connection snapshot. */
  readonly listQueues: (scope: RunnerWorkspaceRef) => AgentMessageQueueSnapshot[];
  /** Reads live changes in their published order. A completed turn delivers the next message. */
  readonly observeChanges: (
    envelopes: ReadonlyArray<AgentSessionLiveEnvelope>,
    journaled?: boolean,
  ) => Effect.Effect<void>;
  readonly verifyRunner: (runnerId: string) => Effect.Effect<void, HostError>;
  readonly initialize: () => Effect.Effect<void, HostError>;
  /** Tells if the queue keeps a submission whose delivery started or has no known result. */
  readonly holdsSubmission: (ref: AgentSessionLiveRef, submissionId: string) => boolean;
  /** A recovered queue can deliver once its session reattaches in this host run. */
  readonly observeAttached: (ref: AgentSessionLiveRef) => void;
  /**
   * Pauses each waiting queue whose session runs a foreground turn, because the shutdown
   * interrupts that turn. Call it before the runtimes stop.
   */
  readonly pauseInterruptedTurns: (stoppingRunnerId?: string | null) => Effect.Effect<void>;
  readonly holdRunner: (runnerId: string) => void;
  readonly evict: (cleared: ClearedQueues) => void;
  readonly evictWorkspace: (workspaceId: string) => void;
  /** Drops the queues of a removed runner. Their files stay on its machine. */
  readonly evictRunner: (runnerId: string) => void;
  /** A stop keeps the queue, but delivery waits until the user resumes it. */
  readonly pauseForStop: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
};

export const createAgentMessageDeliveryService = (
  dependencies: AgentMessageDeliveryDependencies,
): AgentMessageDeliveryService & SubagentMessageDelivery => {
  const conditions = createSessionConditions(dependencies.subagents?.hold);
  const registry = createQueueRegistry({
    publishSnapshot: (queue) => {
      dependencies.publish({ type: "message_queue_updated", queue });
      dependencies.subagents?.queueChanged(queue.target, !!queue.pause);
    },
    onForgotten: conditions.forget,
    now: dependencies.now,
    isWorkspaceBlocked: dependencies.isWorkspaceBlocked,
  });
  const { publish, forgetIfUnused, queueFor } = registry;
  const persistence = createQueuePersistence(registry, dependencies.persistence);
  const { mutate, mutateObserved, holdAfterWriteFailure } = persistence;
  const commitFact = createSessionFactCommit(persistence.reconcile, conditions.observeReplay);
  const { pause, observePause, pauseForStop, resume, endUsageLimitPause } = createQueuePauses({
    isBlockedOnInput: conditions.isBlockedOnInput,
    registry,
    mutate,
    mutateObserved,
    holdAfterWriteFailure,
    commitQueueResume: dependencies.commitQueueResume,
    ignorePause: (queue) =>
      !!(
        dependencies.isClosing?.() ||
        dependencies.isWorkspaceBlocked?.(queue.target.sessionScope.workspaceId)
      ),
  });
  const submissions = createSubmissionReservations(dependencies.submissionFingerprint);

  const { release, settle, steer, steerEntry } = createQueuedMessageDispatch({
    dependencies,
    registry,
    conditions,
    persistence,
    observePause,
  });

  const enqueue = createMessageQueueAdmission({ persistence, registry, release });

  /** The send keeps the queue, so the queue stays the queue of its session until the send ends. */
  const submitDefault = (content: SubmittedContent, options?: SubmitOptions) =>
    Effect.gen(function* () {
      const queue = queueFor(content);
      yield* persistence.determineOwner(queue);
      if (conditions.holdsInQueue(queue, content.parts)) {
        return yield* enqueue(queue, content, "last", options);
      }
      queue.sendingNewTurn = true;
      return yield* Effect.gen(function* () {
        const outcome = reconcileAcceptedOutcome(
          yield* sendOutcome(dependencies.send({ ...content, delivery: "new_turn" }, options)),
        );
        switch (outcome.kind) {
          case "accepted":
            if (yield* mutate(queue, (draft) => Effect.sync(() => endPauseIfEmpty(draft, true))))
              publish(queue);
            queue.sendingNewTurn = false;
            settle(queue, endsWithoutTurn(content.parts, outcome));
            return { kind: "accepted", acceptedMessage: outcome.acceptedMessage } as const;
          case "busy": {
            const queued = yield* enqueue(queue, content, "first", options);
            queue.sendingNewTurn = false;
            settle(queue);
            return queued;
          }
          case "unknown":
            return yield* enqueue(queue, content, "first", options, undefined, {
              messageId: outcome.messageId,
            });
          case "accepted_then_failed":
            yield* mutate(queue, (draft) =>
              Effect.sync(() => {
                if (!draft.entries.length || !draft.pause)
                  draft.pause = { cause: "accepted_then_failed", detail: outcome.error.message };
              }),
            );
            publish(queue);
            break;
          case "refused":
            break;
        }
        if (yield* mutate(queue, (draft) => Effect.sync(() => endPauseIfEmpty(draft))))
          publish(queue);
        queue.sendingNewTurn = false;
        settle(queue, outcome.kind === "refused" && queue.entries.length > 0);
        return yield* Effect.fail(outcome.error);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            queue.sendingNewTurn = false;
            forgetIfUnused(queue);
          }),
        ),
      );
    });

  /** A failed steer pauses the session's current queue, which can change during the send. */
  const submitSteer = (content: SubmittedContent, options?: SubmitOptions) =>
    Effect.gen(function* () {
      const sent = yield* steer(content, options);
      const outcome = sent.kind === "blocked" ? sent : reconcileAcceptedOutcome(sent);
      switch (outcome.kind) {
        case "accepted":
          return { kind: "accepted", acceptedMessage: outcome.acceptedMessage } as const;
        case "unknown":
          return yield* enqueue(queueFor(content), content, "first", options, undefined, {
            messageId: outcome.messageId,
          });
        case "accepted_then_failed":
          yield* pause(content, { cause: "accepted_then_failed", detail: outcome.error.message });
          break;
        case "busy":
          return yield* enqueue(queueFor(content), content, "first", options);
        case "refused":
          yield* pause(content, { cause: "steer_failed", detail: outcome.error.message });
          break;
        case "blocked":
          // Nothing reached the runtime, so the queue does not pause.
          break;
      }
      return yield* Effect.fail(outcome.error);
    });

  const evictMatching = (matches: (target: AgentMessageTarget) => boolean) => {
    for (const queue of registry.all()) {
      if (!matches(queue.target)) continue;
      queue.entries = [];
      queue.pause = null;
      queue.sendingNewTurn = false;
      queue.queuedSteerInFlight = false;
      publish(queue);
    }
  };

  const releaseAfterTurn = (queue: MessageQueue) =>
    Effect.gen(function* () {
      if (dependencies.isClosing?.()) return;
      yield* endUsageLimitPause(queue);
      release(queue);
    });

  const resolveAccepted = (ref: AgentSessionLiveRef, acceptedMessage: AcceptedAgentUserMessage) =>
    Effect.gen(function* () {
      const queue = registry.findFor(ref);
      if (!queue) return;
      const entry = yield* mutateObserved(queue, (draft) =>
        Effect.sync(() => removeAcceptedEntry(draft, acceptedMessage)),
      );
      if (entry) publish(queue);
    });

  return {
    sendNotice: (input, options) =>
      sendOutcome(
        dependencies.runOperation(
          input,
          // A release that held the session until now can have closed the parent.
          (dependencies.subagents?.reopen(input) ?? Effect.void).pipe(
            Effect.andThen(() =>
              dependencies.send(
                { ...input, resolvedQuestionRequestIds: [] },
                { ...options, notice: true },
              ),
            ),
          ),
          input.submissionId,
        ),
      ),
    canSteerNotice: (ref) =>
      ref.runtimeKind === "codex" || ref.runtimeKind === "opencode"
        ? dependencies
            .steeringAvailability(ref.runtimeKind, ref)
            .pipe(Effect.map((value) => value.available))
        : Effect.succeed(false),
    noticePaused: (ref) => {
      const queue = registry.findFor(ref);
      return !!(
        queue?.pause ||
        queue?.pauseHold?.blocksDelivery ||
        dependencies.isClosing?.() ||
        dependencies.isWorkspaceBlocked?.(ref.workspaceId)
      );
    },
    releaseQueue: (ref) => {
      const queue = registry.findFor(ref);
      if (queue) release(queue);
    },
    cancelQueue: (ref) =>
      Effect.gen(function* () {
        const queue = registry.findFor(ref);
        if (!queue) return;
        yield* mutate(queue, (draft) =>
          Effect.sync(() => {
            draft.entries = [];
            draft.pause = null;
          }),
        );
        publish(queue);
      }),
    submit: (input, options, queuedCommit) =>
      submissions.reserve(
        input,
        dependencies.runOperation(
          input,
          Effect.gen(function* () {
            if (conditions.isBlockedOnInput(agentSessionRefKey(input)))
              return yield* blockedOnInputError();
            if (dependencies.subagents) yield* dependencies.subagents.reopen(input);
            // The prepared message carries the stored destination, which keys its queue.
            const prepared = yield* dependencies.prepare(contentOf(input));
            delete prepared.systemPrompt;
            delete prepared.resolvedQuestionRequestIds;
            const content = { ...prepared, submissionId: input.submissionId };
            // Pending input refuses the message, so the composer keeps the draft.
            if (conditions.isBlockedOnInput(agentSessionRefKey(content))) {
              return yield* blockedOnInputError();
            }
            if (queuedCommit)
              return yield* enqueue(queueFor(content), content, "last", options, queuedCommit).pipe(
                Effect.uninterruptible,
              );
            return yield* input.mode === "default" ||
            dependencies.subagents?.holdSteer(agentSessionRefKey(content))
              ? submitDefault(content, options)
              : submitSteer(content, options);
          }),
          input.submissionId,
        ),
      ),
    manage: createQueueActions({
      dependencies,
      registry,
      conditions,
      mutate,
      release,
      resume,
      steerEntry,
    }),
    commitFact,
    recordReceipt: (target, accepted, side) =>
      Effect.gen(function* () {
        const fact = acceptanceFact(target, accepted);
        const publications = yield* commitFact(fact, side, (write) =>
          dependencies.persistence.store.commitReceipt(fact, write),
        );
        for (const work of publications) yield* work;
      }),
    matchingSubmission: (ref, message) => {
      const queue = registry.findFor(ref);
      return queue && findAcceptedEntry(queue, message)?.content;
    },
    listQueues: registry.list,
    holdsSubmission: (ref, submissionId) =>
      registry
        .findFor(ref)
        ?.entries.some(
          (entry) =>
            entry.submissionId === submissionId &&
            (entry.state === "acceptance_unknown" || isQueuedDeliveryStarted(entry)),
        ) ?? false,
    observeAttached: (ref) => {
      const key = agentSessionRefKey(ref);
      if (!conditions.attach(key)) return;
      const queue = registry.find(key);
      if (!queue) return;
      // The replayed facts can already tell that the last turn completed.
      if (conditions.isLastTurnConfirmed(key))
        dependencies.runInBackground(releaseAfterTurn(queue));
      else release(queue);
    },
    holdRunner: (runnerId) => {
      for (const queue of registry.all()) {
        if (queue.target.runnerId !== runnerId) continue;
        queue.runnerGeneration++;
        conditions.recover(queue.key);
      }
    },
    pauseInterruptedTurns: (stoppingRunnerId) =>
      Effect.forEach(
        registry
          .all()
          .filter(
            (queue) =>
              (stoppingRunnerId === undefined || queue.target.runnerId === stoppingRunnerId) &&
              queue.pause === null &&
              queue.entries.length > 0 &&
              conditions.isWorking(queue.key),
          ),
        (queue) => observePause(queue.target, { cause: "turn_interrupted" }),
        { discard: true },
      ),
    verifyRunner: persistence.verifyRunner,
    initialize: () =>
      persistence.initialize((queue) => {
        conditions.recover(queue.key);
        for (const entry of queue.entries) submissions.reserveRecovered(entry.submissionId);
      }),
    evict: (cleared) => {
      evictMatching((target) =>
        cleared.keys.some(
          (key) =>
            key.runnerId === target.runnerId &&
            key.workspaceId === target.sessionScope.workspaceId &&
            key.runtimeKind === target.runtimeKind &&
            key.externalSessionId === target.externalSessionId &&
            key.workingDirectory === target.workingDirectory,
        ),
      );
      dependencies.runInBackground(persistence.removeEntries(cleared.entries));
    },
    evictWorkspace: (workspaceId) =>
      evictMatching((target) => target.sessionScope.workspaceId === workspaceId),
    evictRunner: (runnerId) => evictMatching((target) => target.runnerId === runnerId),
    observeChanges: (envelopes, journaled = false) =>
      Effect.gen(function* () {
        const completed = new Set<MessageQueue>();
        const ready = new Set<MessageQueue>();
        const changes = envelopes.flatMap((envelope) => [
          ...sessionChanges(envelope),
          ...omittedQueueSessions(envelope, registry.list),
        ]);
        for (const envelope of changes) {
          const signal = conditions.observe(envelope);
          if (signal?.kind === "delivery_ready") {
            const queue = registry.find(signal.sessionKey);
            if (queue) ready.add(queue);
          } else if (signal?.kind === "pause") {
            yield* observePause(signal.ref, signal.pause, journaled);
          } else if (signal?.kind === "user_message") {
            yield* resolveAccepted(signal.ref, signal.acceptedMessage);
          } else if (signal?.kind === "turn_completed") {
            const queue = registry.findFor(signal.ref);
            if (queue) completed.add(queue);
          }
        }
        for (const queue of completed) {
          ready.delete(queue);
          yield* releaseAfterTurn(queue);
        }
        for (const queue of ready) release(queue);
      }),
    pauseForStop,
  };
};
