import type { AgentQueuedMessage } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  hasForegroundTurn,
  type QueuedMessageSteerContext,
  queuedMessageSteerBlockedReason,
} from "@openducktor/frontend-core/sessions/send/agent-chat-steering";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import type { AgentChatComposerModel } from "./agent-chat.types";

const UNSTEERABLE_STATE_REASONS = {
  editing: "Save or cancel the edit of the queued message first.",
  sending: "Wait until the queued message that is on its way arrives.",
  steering: "Wait until the queued message that is on its way arrives.",
  acceptance_unknown:
    "Check the conversation for the message with unknown delivery, and dismiss it first.",
} satisfies Record<Exclude<AgentQueuedMessage["state"], "queued">, string>;

/** The messages that steer in queue order, and why the next message cannot steer. */
type QueuedSteerPlan = { submissionIds: string[]; stopReason: string | null };

const planQueuedSteers = (
  entries: readonly AgentQueuedMessage[],
  context: QueuedMessageSteerContext,
): QueuedSteerPlan => {
  const submissionIds: string[] = [];
  for (const entry of entries) {
    const stopReason =
      entry.state === "queued"
        ? queuedMessageSteerBlockedReason(entry, context)
        : UNSTEERABLE_STATE_REASONS[entry.state];
    if (stopReason) return { submissionIds, stopReason };
    submissionIds.push(entry.submissionId);
  }
  return { submissionIds, stopReason: null };
};

/**
 * Steers the queued messages into the running turn, one at a time and in queue order. The run
 * stops at the first message that cannot steer, so the queue keeps its order. The run uses the
 * session state of its start, so a switch to another chat does not change it. Without a running
 * turn, each steer would start a new turn, so nothing happens.
 */
export function useSteerQueuedMessages(): (model: AgentChatComposerModel) => void {
  const runningSessionKeys = useRef(new Set<string | null>());

  return useCallback((model: AgentChatComposerModel): void => {
    const { messageQueue, displayedSessionKey } = model;
    const entries = messageQueue?.queue?.entries ?? [];
    if (
      !messageQueue ||
      entries.length === 0 ||
      !hasForegroundTurn(model) ||
      runningSessionKeys.current.has(displayedSessionKey)
    )
      return;
    const { submissionIds, stopReason } = planQueuedSteers(entries, model);
    runningSessionKeys.current.add(displayedSessionKey);
    void (async () => {
      try {
        for (const submissionId of submissionIds) {
          // The host steers one queued message at a time, and the order must stay.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await messageQueue.onAction({ kind: "steer", submissionId });
        }
        if (stopReason) toast.error("Cannot steer this message", { description: stopReason });
      } catch (error) {
        toast.error("Queued message action failed", { description: errorMessage(error) });
      } finally {
        runningSessionKeys.current.delete(displayedSessionKey);
      }
    })();
  }, []);
}
