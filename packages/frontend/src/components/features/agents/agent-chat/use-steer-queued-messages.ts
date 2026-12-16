import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { queuedMessageSteerBlockedReason } from "@openducktor/frontend-core/sessions/send/agent-chat-steering";
import { useCallback, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import type { AgentChatComposerModel } from "./agent-chat.types";

/**
 * Steers each queued message, one at a time and in queue order. The first message that cannot
 * steer stops the run, so the messages keep their order. A call during a run does nothing.
 */
export function useSteerQueuedMessages(model: AgentChatComposerModel): () => void {
  const modelRef = useRef(model);
  const runningRef = useRef(false);
  useLayoutEffect(() => {
    modelRef.current = model;
  }, [model]);

  return useCallback((): void => {
    const messageQueue = modelRef.current.messageQueue;
    const queued = (messageQueue?.queue?.entries ?? []).filter((entry) => entry.state === "queued");
    if (!messageQueue || queued.length === 0 || runningRef.current) return;
    runningRef.current = true;
    void (async () => {
      try {
        for (const entry of queued) {
          const blockedReason = queuedMessageSteerBlockedReason(entry, modelRef.current);
          if (blockedReason) {
            toast.error("Cannot steer this message", { description: blockedReason });
            return;
          }
          // The host steers one queued message at a time, and the order must stay.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await messageQueue.onAction({ kind: "steer", submissionId: entry.submissionId });
        }
      } catch (error) {
        toast.error("Queued message action failed", { description: errorMessage(error) });
      } finally {
        runningRef.current = false;
      }
    })();
  }, []);
}
