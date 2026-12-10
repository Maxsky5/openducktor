import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import { actionError, type MessageQueue, type QueuePause } from "./agent-message-queue-model";
import type { createQueuePersistence } from "./agent-message-queue-persistence";
import type { createQueueRegistry } from "./agent-message-queue-registry";
import { nextUsageLimitStop, type UsageLimitStopSignal } from "./usage-limit-stop-signal";

type UsageLimitPause = Extract<QueuePause, { cause: "usage_limit" }>;

const stopSignal = (pause: QueuePause): UsageLimitStopSignal => {
  switch (pause.cause) {
    case "usage_limit":
      return { kind: "limit_error", stopId: pause.stopId };
    case "turn_failed":
      return { kind: "turn_end", outcome: "failed" };
    case "turn_interrupted":
      return { kind: "turn_end", outcome: "interrupted" };
    default:
      return { kind: "other" };
  }
};

/** The usage-limit pause after a new pause signal. The same pause means no change. */
const followUsageLimitPause = (current: UsageLimitPause, next: QueuePause): QueuePause => {
  switch (nextUsageLimitStop(current, stopSignal(next))) {
    case "same_stop":
      return current;
    case "turn_ended":
      return { ...current, turnEnded: true };
    case "replaced":
      // A new stop, a failed resume, or a stop by the user replaces the usage-limit pause.
      return next;
  }
};

/** Owns the pause rules of the queues. Callers publish nothing for a pause. */
export const createQueuePauses = ({
  isBlockedOnInput,
  registry,
  mutate,
  mutateObserved,
  holdAfterWriteFailure,
  commitQueueResume,
  ignorePause,
  canonicalizeRepoPath,
}: {
  isBlockedOnInput: (sessionKey: string) => boolean;
  registry: ReturnType<typeof createQueueRegistry>;
  mutate: ReturnType<typeof createQueuePersistence>["mutate"];
  mutateObserved: ReturnType<typeof createQueuePersistence>["mutateObserved"];
  holdAfterWriteFailure: ReturnType<typeof createQueuePersistence>["holdAfterWriteFailure"];
  commitQueueResume: <A>(commit: () => A) => Effect.Effect<A, HostError>;
  ignorePause: (queue: MessageQueue) => boolean;
  canonicalizeRepoPath: (repoPath: string) => Effect.Effect<string, HostError>;
}) => {
  const applyPause = (queue: MessageQueue, pause: QueuePause): void => {
    if (queue.pause?.cause === "acceptance_unknown") return;
    if (queue.pause?.cause === "usage_limit") {
      const next = followUsageLimitPause(queue.pause, pause);
      if (next === queue.pause) return;
      queue.pause = next;
      return;
    }
    if (queue.pause !== null) return;
    if (queue.entries.length === 0 && !queue.sendingNewTurn) return;
    queue.pause = pause;
  };

  const writePause = <E>(
    ref: AgentSessionLiveRef,
    cause: QueuePause,
    write: (
      queue: MessageQueue,
      apply: (draft: MessageQueue) => Effect.Effect<boolean>,
    ) => Effect.Effect<boolean | undefined, E>,
  ) =>
    Effect.gen(function* () {
      const queue = registry.findFor(ref);
      if (!queue || ignorePause(queue)) return;
      const hold = { blocksDelivery: true, writeFailed: queue.pauseHold?.writeFailed ?? false };
      queue.pauseHold = hold;
      const changed = yield* write(queue, (draft) =>
        Effect.sync(() => {
          applyPause(draft, cause);
          return draft.pause !== queue.pause;
        }),
      );
      hold.blocksDelivery = hold.writeFailed;
      if (changed) registry.publish(queue);
    });

  // A failed write keeps delivery held and shows the storage notice, so the user can resume later.
  const pause = (ref: AgentSessionLiveRef, cause: QueuePause) =>
    writePause(ref, cause, (queue, apply) =>
      mutate(queue, apply).pipe(
        Effect.tapError((failure) => holdAfterWriteFailure(queue, failure)),
      ),
    );
  return {
    pause,
    observePause: (ref: AgentSessionLiveRef, cause: QueuePause) =>
      writePause(ref, cause, mutateObserved),
    pauseForStop: (ref: AgentSessionLiveRef) =>
      Effect.suspend(() =>
        registry.findFor(ref)
          ? pause(ref, { cause: "stopped" })
          : canonicalizeRepoPath(ref.repoPath).pipe(
              Effect.flatMap((repoPath) => pause({ ...ref, repoPath }, { cause: "stopped" })),
            ),
      ),
    resume: (queue: MessageQueue, hold: MessageQueue["pauseHold"]) =>
      Effect.gen(function* () {
        yield* mutate(
          queue,
          (draft) =>
            commitQueueResume(() => {
              if (queue.pauseHold !== hold)
                throw actionError("The queue was paused again. Review it before resuming.");
              draft.pause = null;
            }),
          { confirmWrite: hold?.writeFailed ?? false },
        );
        if (hold) {
          hold.blocksDelivery = false;
          hold.writeFailed = false;
        }
      }),
    releaseAfterCompletedTurn: (queue: MessageQueue): void => {
      if (queue.pause?.cause !== "usage_limit" || !queue.pause.turnEnded) return;
      if (queue.entries.some((entry) => entry.state === "acceptance_unknown")) return;
      if (isBlockedOnInput(queue.key)) return;
      queue.pause = null;
    },
  };
};
