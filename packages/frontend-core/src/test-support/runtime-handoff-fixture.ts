import {
  HANDOFF_ATTEMPT_MISSING,
  type AgentChatHandoffResult,
  type AgentChatRef,
} from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";
import type { AgentSessionsStore } from "../sessions/agent-sessions-store";
import { TEST_RUNNER_ID } from "./runner-fixture";

export const chat = {
  kind: "workspace_session",
  workspaceId: "workspace",
  sessionId: "chat",
} satisfies AgentChatRef;
/** The native session that starts the handoff, without its runner. */
export const sourceNative = {
  runtimeKind: "opencode",
  externalSessionId: "one",
  workingDirectory: "/repo",
} as const;
export const targetNative = {
  ...sourceNative,
  runtimeKind: "codex",
  externalSessionId: "two",
} as const;
export const source = { ...sourceNative, runnerId: TEST_RUNNER_ID } as const;
export const target = { ...targetNative, runnerId: TEST_RUNNER_ID } as const;
export const destination = {
  runtimeKind: "codex",
  providerId: "openai",
  modelId: "gpt-5.5",
} as const;
export const acceptedLink = {
  runnerId: TEST_RUNNER_ID,
  from: sourceNative,
  to: targetNative,
  partialHistory: false,
  firstMessageId: "turn",
};
export const parts = [{ kind: "text", text: "Continue the review." }] as const;

export const outcome = (
  submissionId: string,
  status: "uncertain" | "accepted" | "committed",
): AgentChatHandoffResult => {
  const result: AgentChatHandoffResult = {
    ref: { ...source, workspaceId: chat.workspaceId },
    submissionId,
    kind: "handoff",
    pending: false,
    nativeOutcome: status === "committed" ? "accepted" : status,
    handoff: { chat, destination, expectedActive: sourceNative },
  };
  if (status !== "uncertain") result.handoff.acceptedLink = acceptedLink;
  if (status === "committed") result.handoff.committed = true;
  return result;
};

export const missing = (submissionId: string) =>
  new HostInvokeError("No delivery record for this submission yet", {
    kind: "session_operation",
    observation: {
      ref: { ...source, workspaceId: chat.workspaceId },
      kind: "handoff",
      submissionId,
      pending: false,
      nativeOutcome: "uncertain",
      failure: {
        stage: "check",
        code: HANDOFF_ATTEMPT_MISSING,
        message: "No delivery record for this submission yet",
        nextAction: "Keep the draft and check delivery again.",
      },
    },
  });

export const attach = (
  sessions: AgentSessionsStore,
  hostEpoch: string,
  sessionOperations: AgentChatHandoffResult[] = [],
) => {
  sessions.applyLiveSessionEnvelope({
    type: "snapshot",
    isConnectionSnapshot: true,
    hostEpoch,
    runnerId: TEST_RUNNER_ID,
    workspaceId: chat.workspaceId,
    sessions: [],
    messageQueues: [],
    sessionOperations,
  });
  sessions.setSessionCollection((current) => current);
};
