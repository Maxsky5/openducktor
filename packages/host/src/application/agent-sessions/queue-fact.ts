import type { SessionFact } from "@openducktor/contracts/runner-link";
import type { PersistedQueueState } from "../../ports/session-message-queue-store-port";
import { followUsageLimitPause } from "./agent-message-queue-pauses";

/** Reduce journaled outcomes against the queue that the transaction read, including a sibling's changes. */
export const applyQueueFact = (
  before: PersistedQueueState,
  fact: SessionFact,
): PersistedQueueState => {
  const { entries, pause } = before;
  if (fact.kind === "user_message_accepted") {
    const accepted = entries.find(
      (entry) =>
        (entry.state === "acceptance_unknown" && entry.unknownMessageId === fact.userMessageId) ||
        (entry.state !== "queued" && entry.submissionId === fact.submissionId),
    );
    if (!accepted) return before;
    const remaining = entries.filter((entry) => entry !== accepted);
    return {
      entries: remaining,
      pause: !remaining.length
        ? null
        : pause?.cause === "acceptance_unknown" &&
            !remaining.some((entry) => entry.state === "acceptance_unknown")
          ? { cause: "acceptance_confirmed" }
          : pause,
    };
  }
  if (fact.kind !== "turn_ended" || fact.outcome === "completed" || !entries.length) return before;
  const stopped = {
    cause: fact.outcome === "failed" ? ("turn_failed" as const) : ("turn_interrupted" as const),
  };
  const next =
    pause?.cause === "usage_limit" ? followUsageLimitPause(pause, stopped) : (pause ?? stopped);
  return next === pause ? before : { entries, pause: next };
};
