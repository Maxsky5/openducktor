import type { LaunchTransfer } from "./transferred-launch";
import type { createQueueRegistry } from "./agent-message-queue-registry";
import type { createQueuePersistence } from "./agent-message-queue-persistence";
import {
  markAcceptanceUnknown,
  type MessageQueue,
  type SubmittedContent,
} from "./agent-message-queue-model";
import { Context, Effect } from "effect";
import { toHostOperationError, type HostError } from "../../effect/host-errors";
import type { AgentSessionSendOptions } from "../../ports/agent-session-live-adapter-port";
import type { QueueWrite } from "../../ports/session-message-queue-store-port";

/** Marks admission as soon as the task write commits, before the task update is published. */
export type QueuedSubmissionCommit = (
  write: QueueWrite,
  onCommitted: () => void,
) => Effect.Effect<unknown, HostError>;

/** A held launch precedes messages admitted while it waited for the owner. */
export type LaunchPosition = {
  earlier: Set<string>;
  inserted: Set<string>;
  transfer?: LaunchTransfer;
};
export const CurrentLaunchPosition = Context.Reference<LaunchPosition | undefined>(
  "@openducktor/host/CurrentLaunchPosition",
  { defaultValue: () => undefined },
);

export type SubmitOptions = AgentSessionSendOptions & {
  onQueued?: (state: "queued" | "acceptance_unknown") => void;
};

export const createMessageQueueAdmission = ({
  persistence,
  registry,
  release,
}: {
  persistence: ReturnType<typeof createQueuePersistence>;
  registry: ReturnType<typeof createQueueRegistry>;
  release: (queue: MessageQueue) => void;
}) => {
  const { mutate } = persistence;
  const { publish, forgetIfUnused } = registry;
  const enqueue = (
    queue: MessageQueue,
    content: SubmittedContent,
    position: "first" | "last",
    options?: SubmitOptions,
    queuedCommit?: QueuedSubmissionCommit,
    unknown?: { messageId: string | undefined },
  ) =>
    Effect.gen(function* () {
      yield* persistence.determineOwner(queue);
      const state = unknown ? ("acceptance_unknown" as const) : ("queued" as const);
      yield* mutate(
        queue,
        (draft, keep) =>
          Effect.gen(function* () {
            yield* Effect.try({
              try: () => options?.assertCurrent?.(),
              catch: (cause) => toHostOperationError(cause, "agent-message-delivery.enqueue"),
            });
            const reserved = yield* CurrentLaunchPosition;
            const entry = registry.enqueue(draft, content, position);
            if (reserved && position === "last") {
              const later = draft.entries.findIndex(
                (e) =>
                  !reserved.earlier.has(e.submissionId) && !reserved.inserted.has(e.submissionId),
              );
              if (later >= 0 && later < draft.entries.length - 1) {
                draft.entries.pop();
                draft.entries.splice(later, 0, entry);
              }
              reserved.inserted.add(entry.submissionId);
            }
            if (unknown) {
              markAcceptanceUnknown(entry, unknown.messageId);
              draft.pause ??= { cause: "acceptance_unknown" };
            }
            yield* keep(entry, unknown !== undefined);
          }),
        {
          ...(queuedCommit && { commit: queuedCommit }),
          onCommitted: () => options?.onQueued?.(state),
        },
      ).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            if (queue.entries.some((entry) => entry.submissionId === content.submissionId)) {
              publish(queue);
              if (queuedCommit) release(queue);
            } else forgetIfUnused(queue);
          }),
        ),
      );
      const snapshot = publish(queue);
      if (queuedCommit) release(queue);
      return { kind: "queued" as const, queue: snapshot };
    });

  return enqueue;
};
