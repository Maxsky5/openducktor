import { TEST_RUNNER_ID } from "./runner-fixture";
import type {
  AgentMessageQueuePause,
  AgentMessageQueueSnapshot,
  AgentMessageTarget,
  AgentQueuedMessage,
} from "@openducktor/contracts";
import type { AgentMessageSendReceipt, AgentSessionIdentity } from "../types/agent-orchestrator";

export const createAgentMessageSendReceipt = (
  recipient: AgentSessionIdentity = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "opencode",
    externalSessionId: "builder",
    workingDirectory: "/tmp/worktree/task-10",
  },
): Extract<AgentMessageSendReceipt, { outcome: "accepted" }> => ({
  outcome: "accepted",
  recipient,
  acceptedMessage: {
    type: "user_message",
    externalSessionId: recipient.externalSessionId,
    timestamp: "2026-10-08T00:00:00.000Z",
    messageId: "accepted-message",
    message: "Resolve the Git conflict",
    parts: [{ kind: "text", text: "Resolve the Git conflict" }],
    state: "read",
  },
  postAcceptanceFailure: null,
});

/** A host message queue with one queued text message for each text. */
export const createAgentMessageQueueSnapshot = ({
  target,
  revision = 1,
  texts = [],
  pause = null,
}: {
  target: AgentMessageTarget;
  revision?: number;
  /** Each text gets the submission ID "submission-<text>". */
  texts?: readonly string[];
  pause?: AgentMessageQueuePause | null;
}): AgentMessageQueueSnapshot => ({
  target,
  revision,
  entries: texts.map((text) => {
    const entry: AgentQueuedMessage = {
      submissionId: `submission-${text}`,
      parts: [{ kind: "text", text }],
      queuedAt: "2026-10-08T10:00:00.000Z",
      state: "queued",
    };
    return entry;
  }),
  pause,
});
