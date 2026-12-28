import {
  type AgentMessageQueueSnapshot,
  type AgentSessionLiveSnapshot,
  SESSION_WAIT_REPLY_MAX_CHARS,
  type WaitSessionReplyResult,
} from "@openducktor/contracts";
import { liveStatus } from "./session-directory-service";
import type { TrackedSend } from "./session-send-tracker";

/** What a wait tells an agent about its send, from the send, its session and its queue. */
export const waitResultOf = (
  send: TrackedSend,
  snapshot: AgentSessionLiveSnapshot | undefined,
  queue: AgentMessageQueueSnapshot | undefined,
): WaitSessionReplyResult => {
  const maxChars = SESSION_WAIT_REPLY_MAX_CHARS;
  switch (send.state) {
    case "removed":
      return { status: "removed", detail: "The message left the queue before the agent read it." };
    case "ended": {
      if (send.outcome === "failed")
        return {
          status: "failed",
          detail: send.error ? `The session failed: ${send.error}` : "The turn failed.",
        };
      if (send.outcome === "interrupted") return { status: "stopped", detail: "The turn stopped." };
      if (!send.reply) return { status: "completed" };
      const { text, messageId } = send.reply;
      // A cut reply names where its rest starts, as a cut message of a read does.
      if (text.length <= maxChars) return { status: "completed", reply: { text } };
      return {
        status: "completed",
        reply: { text: text.slice(0, maxChars), messageId, nextTextOffset: maxChars },
        detail: "The reply is cut. Read the rest with odt_read_session.",
      };
    }
    case "pending":
    case "inbox":
    case "accepted":
      if (send.state !== "accepted" && queue?.pause)
        return {
          status: "queue_paused",
          detail: `The queue of the session is paused: ${queue.pause.message}`,
        };
      if (liveStatus(snapshot) === "waiting_for_input")
        return {
          status: "waiting_for_input",
          detail: "The session waits for an answer from the user.",
        };
      return { status: "still_working" };
  }
};
