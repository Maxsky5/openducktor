import type {
  AgentMessageQueueAction,
  AgentMessageQueueManageResult,
} from "@openducktor/contracts";
import {
  agentSessionScopesEqual,
  BLOCKED_ON_INPUT_REASON,
  isQueuedDeliveryStarted,
} from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentMessageDeliveryDependencies,
  AgentMessageDeliveryService,
} from "./agent-message-delivery-service";
import type { createQueuedMessageDispatch } from "./agent-message-queue-dispatch";
import type { createSessionConditions } from "./agent-message-session-conditions";
import type { createQueueRegistry } from "./agent-message-queue-registry";
import type { createQueuePersistence } from "./agent-message-queue-persistence";
import type { createQueuePauses } from "./agent-message-queue-pauses";
import {
  ACCEPTANCE_UNKNOWN_REASON,
  QUEUE_SETTLEMENT_WRITE_FAILED_REASON,
  SESSION_LEFT_RUNTIME_REASON,
  actionError,
  changeEntry,
  findEntry,
  type MessageQueue,
} from "./agent-message-queue-model";

export const createQueueActions = ({
  dependencies,
  registry,
  conditions,
  mutate,
  release,
  resume,
  steerEntry,
}: {
  dependencies: AgentMessageDeliveryDependencies;
  registry: ReturnType<typeof createQueueRegistry>;
  conditions: ReturnType<typeof createSessionConditions>;
  mutate: ReturnType<typeof createQueuePersistence>["mutate"];
  resume: ReturnType<typeof createQueuePauses>["resume"];
} & Pick<
  ReturnType<typeof createQueuedMessageDispatch>,
  "release" | "steerEntry"
>): AgentMessageDeliveryService["manage"] => {
  const { publish } = registry;
  const publishAndRelease = (queue: MessageQueue): AgentMessageQueueManageResult => {
    const snapshot = publish(queue);
    release(queue);
    return { queue: snapshot };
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

  return (input) =>
    Effect.gen(function* () {
      const target = input;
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
          if (current && !agentSessionScopesEqual(current.target.sessionScope, input.sessionScope))
            return yield* actionError(
              "This queue belongs to another session. Reload the session and try again.",
            );
          return yield* applyAction(current, action);
        }),
        action.kind === "steer" ? action.submissionId : undefined,
      );
    });
};
