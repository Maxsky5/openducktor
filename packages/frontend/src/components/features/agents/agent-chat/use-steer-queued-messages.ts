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

type SteerableChat = QueuedMessageSteerContext &
  Pick<AgentChatComposerModel, "displayedSessionKey"> &
  Pick<AgentChatComposerModel["delivery"], "messageQueue">;

const UNSTEERABLE_STATE_REASONS = {
  editing: "Save or cancel the edit of the queued message first.",
  sending: "Wait until the queued message that is on its way arrives.",
  steering: "Wait until the queued message that is on its way arrives.",
  acceptance_unknown:
    "Check the conversation for the message with unknown delivery, and dismiss it first.",
} satisfies Record<Exclude<AgentQueuedMessage["state"], "queued">, string>;

/**
 * Steers the queued messages into the running turn, one at a time and in queue order. The run
 * stops at the first message that cannot steer, so the queue keeps its order. The run uses the
 * session state of its start, so a switch to another chat does not change it. Without a running
 * turn, each steer would start a new turn, so nothing happens.
 */
export function useSteerQueuedMessages(): (model: SteerableChat) => void {
  const runningSessionKeys = useRef(new Set<string | null>());

  return useCallback((model: SteerableChat): void => {
    const { messageQueue, displayedSessionKey } = model;
    const entries = messageQueue?.queue?.entries ?? [];
    if (
      !messageQueue ||
      entries.length === 0 ||
      !hasForegroundTurn(model) ||
      runningSessionKeys.current.has(displayedSessionKey)
    )
      return;
    runningSessionKeys.current.add(displayedSessionKey);
    void (async () => {
      try {
        for (const entry of entries) {
          const stopReason =
            entry.state === "queued"
              ? queuedMessageSteerBlockedReason(entry, model)
              : UNSTEERABLE_STATE_REASONS[entry.state];
          if (stopReason) {
            toast.error("Cannot steer this message", { description: stopReason });
            return;
          }
          // The host steers one queued message at a time, and the order must stay.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await messageQueue.onAction({ kind: "steer", submissionId: entry.submissionId });
        }
      } catch (error) {
        toast.error("Queued message action failed", { description: errorMessage(error) });
      } finally {
        runningSessionKeys.current.delete(displayedSessionKey);
      }
    })();
  }, []);
}
