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
  AgentMessageQueueAction,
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
} from "@openducktor/contracts";
import {
  type AgentDeliveryAvailability,
  agentSessionRefKey,
  agentSessionScopesEqual,
  BLOCKED_ON_INPUT_REASON,
  isQueuedDeliveryStarted,
} from "@openducktor/core";
import { Effect } from "effect";
import { type HostError } from "../../effect/host-errors";
import type { AgentSessionSendOptions } from "../../ports/agent-session-live-adapter-port";
import {
  ACCEPTANCE_UNKNOWN_REASON,
  QUEUE_SETTLEMENT_WRITE_FAILED_REASON,
  SESSION_LEFT_RUNTIME_REASON,
  actionError,
  changeEntry,
  contentOf,
  endPauseIfEmpty,
  findAcceptedEntry,
  findEntry,
  type MessageQueue,
  removeEntry,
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
  sendOutcome,
  reconcileAcceptedOutcome,
} from "./agent-message-send-outcome";
import type { AgentSessionSendContent } from "./agent-session-operation-policy";

export type AgentMessageDeliveryDependencies = {
  readonly submissionFingerprint: (input: AgentMessageSubmitInput) => string;
  readonly canonicalizeRepoPath: (repoPath: string) => Effect.Effect<string, HostError>;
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
    options?: AgentSessionSendOptions,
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
  /** Lists the queues of one repository for a connection snapshot. */
  readonly listQueues: (repoPath: string) => AgentMessageQueueSnapshot[];
  /** Reads live changes in their published order. A completed turn delivers the next message. */
  readonly observeChanges: (
    envelopes: ReadonlyArray<AgentSessionLiveEnvelope>,
  ) => Effect.Effect<void>;
  readonly initialize: () => Effect.Effect<void, HostError>;
  /** Tells if the queue keeps a submission whose delivery started or has no known result. */
  readonly holdsSubmission: (ref: AgentSessionLiveRef, submissionId: string) => boolean;
  /** A recovered queue can deliver once its session reattaches in this host run. */
  readonly observeAttached: (ref: AgentSessionLiveRef) => void;
  /**
   * Pauses each waiting queue whose session runs a foreground turn, because the shutdown
   * interrupts that turn. Call it before the runtimes stop.
   */
  readonly pauseInterruptedTurns: () => Effect.Effect<void>;
  readonly evict: (cleared: ClearedQueues) => void;
  readonly reopenWorkspace: (repoPath: string) => Effect.Effect<void, HostError>;
  readonly evictWorkspace: (workspaceId: string) => void;
  /** A stop keeps the queue, but delivery waits until the user resumes it. */
  readonly pauseForStop: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
};

export const createAgentMessageDeliveryService = (
  dependencies: AgentMessageDeliveryDependencies,
): AgentMessageDeliveryService => {
  const registry = createQueueRegistry({
    publishSnapshot: (queue) => dependencies.publish({ type: "message_queue_updated", queue }),
    now: dependencies.now,
    isWorkspaceBlocked: dependencies.isWorkspaceBlocked,
  });
  const { publish, forgetIfUnused, queueFor } = registry;
  const conditions = createSessionConditions();
  const persistence = createQueuePersistence(registry, dependencies.persistence);
  const { mutate, mutateObserved, holdAfterWriteFailure } = persistence;
  const { pause, observePause, pauseForStop, resume, releaseAfterCompletedTurn } =
    createQueuePauses({
      isBlockedOnInput: conditions.isBlockedOnInput,
      registry,
      mutate,
      mutateObserved,
      holdAfterWriteFailure,
      commitQueueResume: dependencies.commitQueueResume,
      canonicalizeRepoPath: dependencies.canonicalizeRepoPath,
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
        const completedTurns = queue.completedTurns;
        const outcome = reconcileAcceptedOutcome(
          yield* sendOutcome(dependencies.send({ ...content, delivery: "new_turn" }, options)),
        );
        switch (outcome.kind) {
          case "accepted":
            if (yield* mutate(queue, (draft) => Effect.sync(() => endPauseIfEmpty(draft, true))))
              publish(queue);
            queue.sendingNewTurn = false;
            settle(queue, completedTurns, endsWithoutTurn(content.parts, outcome));
            return { kind: "accepted", acceptedMessage: outcome.acceptedMessage } as const;
          case "busy": {
            const queued = yield* enqueue(queue, content, "first", options);
            queue.sendingNewTurn = false;
            settle(queue, completedTurns);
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
        settle(queue, completedTurns, outcome.kind === "refused" && queue.entries.length > 0);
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

  const publishAndRelease = (queue: MessageQueue): AgentMessageQueueManageResult => {
    const snapshot = publish(queue);
    release(queue);
    return { queue: snapshot };
  };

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

  const applyAction = (
    queue: MessageQueue | undefined,
    action: AgentMessageQueueAction,
  ): Effect.Effect<AgentMessageQueueManageResult, HostError> =>
    Effect.gen(function* () {
      if (action.kind === "resume") {
        if (!queue) return yield* actionError("This session has no queued messages.");
        const hold = queue.pauseHold;
        if (hold?.writeFailed && queue.entries.some(isQueuedDeliveryStarted))
          return yield* actionError(QUEUE_SETTLEMENT_WRITE_FAILED_REASON);
        // A pause stays while its cause remains. Running work does not block Resume.
        if (queue.entries.some((entry) => entry.state === "acceptance_unknown"))
          return yield* actionError(ACCEPTANCE_UNKNOWN_REASON);
        if (conditions.isBlockedOnInput(queue.key))
          return yield* actionError(BLOCKED_ON_INPUT_REASON);
        const head = queue.entries[0];
        if (head) {
          if (conditions.isDetached(queue.key))
            return yield* actionError(SESSION_LEFT_RUNTIME_REASON);
          yield* dependencies.prepareQueueResume(head.content);
        }
        yield* resume(queue, hold);
        return publishAndRelease(queue);
      }
      const { queue: owner, entry } = yield* findEntry(queue, action.submissionId);
      if (action.kind === "steer") return yield* steerEntry(owner, entry);
      if (action.kind === "save_edit") {
        const prepared = yield* dependencies.prepare({
          ...entry.content,
          parts: action.parts,
        });
        action = { ...action, parts: prepared.parts };
      }
      const change = action;
      const releasesQueue = yield* mutate(owner, (draft, keep) =>
        Effect.gen(function* () {
          const { entry } = yield* findEntry(draft, change.submissionId);
          const releases = yield* changeEntry(draft, entry, change, registry.nextEditId);
          if (change.kind === "save_edit") yield* keep(entry);
          return releases;
        }),
      );
      return releasesQueue ? publishAndRelease(owner) : { queue: publish(owner) };
    });

  const resolveAccepted = (ref: AgentSessionLiveRef, acceptedMessage: AcceptedAgentUserMessage) =>
    Effect.gen(function* () {
      const queue = registry.findFor(ref);
      if (!queue) return;
      const entry = yield* mutateObserved(queue, (draft) =>
        Effect.sync(() => {
          const entry = findAcceptedEntry(draft, acceptedMessage);
          if (!entry) return undefined;
          removeEntry(draft, entry);
          if (
            draft.pause?.cause === "acceptance_unknown" &&
            !draft.entries.some((candidate) => candidate.state === "acceptance_unknown")
          )
            draft.pause = { cause: "acceptance_confirmed" };
          return entry;
        }),
      );
      if (entry) publish(queue);
    });

  return {
    submit: (input, options, queuedCommit) =>
      submissions.reserve(
        input,
        dependencies.runOperation(
          input,
          Effect.gen(function* () {
            const repoPath = yield* dependencies.canonicalizeRepoPath(input.repoPath);
            if (conditions.isBlockedOnInput(agentSessionRefKey({ ...input, repoPath })))
              return yield* blockedOnInputError();
            // The prepared message carries the stored destination, which keys its queue.
            const prepared = yield* dependencies.prepare({ ...contentOf(input), repoPath });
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
            return yield* input.mode === "default"
              ? submitDefault(content, options)
              : submitSteer(content, options);
          }),
          input.submissionId,
        ),
      ),
    manage: (input) =>
      Effect.gen(function* () {
        const repoPath = yield* dependencies.canonicalizeRepoPath(input.repoPath);
        const target = { ...input, repoPath };
        const { action } = input;
        const queue = registry.findFor(target);
        const maintenance =
          action.kind === "dismiss" ||
          action.kind === "remove" ||
          action.kind === "begin_edit" ||
          action.kind === "cancel_edit" ||
          (action.kind === "resume" &&
            queue &&
            (queue.entries.length === 0 ||
              queue.entries.some((entry) => entry.state === "acceptance_unknown")));
        const run = maintenance
          ? (dependencies.runQueueMaintenance ?? dependencies.runOperation)
          : dependencies.runOperation;
        return yield* run(
          target,
          Effect.gen(function* () {
            const current = registry.findFor(target);
            if (
              current &&
              !agentSessionScopesEqual(current.target.sessionScope, input.sessionScope)
            )
              return yield* actionError(
                "This queue belongs to another session. Reload the session and try again.",
              );
            return yield* applyAction(current, action);
          }),
          action.kind === "steer" ? action.submissionId : undefined,
        );
      }),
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
      if (queue) release(queue);
    },
    pauseInterruptedTurns: () =>
      Effect.forEach(
        registry
          .all()
          .filter(
            (queue) =>
              queue.pause === null && queue.entries.length > 0 && conditions.isWorking(queue.key),
          ),
        (queue) => observePause(queue.target, { cause: "turn_interrupted" }),
        { discard: true },
      ),
    initialize: () =>
      persistence.initialize((queue) => {
        conditions.recover(queue.key);
        for (const entry of queue.entries) submissions.reserveRecovered(entry.submissionId);
      }),
    evict: (cleared) => {
      evictMatching((target) =>
        cleared.keys.some(
          (key) =>
            key.workspaceId === target.sessionScope.workspaceId &&
            key.runtimeKind === target.runtimeKind &&
            key.externalSessionId === target.externalSessionId &&
            key.workingDirectory === target.workingDirectory,
        ),
      );
      dependencies.runInBackground(persistence.removeEntries(cleared.entries));
    },
    reopenWorkspace: (repoPath) =>
      Effect.gen(function* () {
        const canonical = yield* dependencies.canonicalizeRepoPath(repoPath);
        for (const queue of registry.all()) {
          if (queue.target.repoPath !== repoPath || canonical === repoPath) continue;
          const restored = registry.rekey(queue, canonical);
          conditions.recover(restored.key);
        }
      }),
    evictWorkspace: (workspaceId) =>
      evictMatching((target) => target.sessionScope.workspaceId === workspaceId),
    observeChanges: (envelopes) =>
      Effect.gen(function* () {
        const pendingTurnCompletions = new Set<MessageQueue>();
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
            yield* observePause(signal.ref, signal.pause);
          } else if (signal?.kind === "user_message") {
            yield* resolveAccepted(signal.ref, signal.acceptedMessage);
          } else if (signal?.kind === "turn_completed") {
            const queue = registry.findFor(signal.ref);
            if (queue) pendingTurnCompletions.add(queue);
          }
        }
        for (const queue of pendingTurnCompletions) {
          queue.completedTurns += 1;
          if (queue.pause?.cause === "usage_limit" && !dependencies.isClosing?.()) {
            const changed = yield* mutateObserved(queue, (draft) =>
              Effect.sync(() => {
                releaseAfterCompletedTurn(draft);
                return draft.pause !== queue.pause;
              }),
            );
            if (changed) publish(queue);
          }
          ready.add(queue);
        }
        for (const queue of ready) release(queue);
      }),
    pauseForStop,
  };
};
