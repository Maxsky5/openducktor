import { describe, expect, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import type { AgentChatMessage } from "../types/agent-orchestrator";
import {
  canResumeInterruptedTurn,
  hasSettledLatestTurn,
  hasUnfinishedLatestTurn,
  isAwaitingReportedTurn,
} from "./agent-session-interrupted-turn";
import { projectSessionTranscriptActivity } from "../sessions/agent-orchestrator/session-read-model/agent-session-live-activity";
import { buildPendingUserMessage } from "../sessions/agent-orchestrator/support/pending-user-message";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

const message = (
  input: Partial<AgentChatMessage> & Pick<AgentChatMessage, "role">,
): AgentChatMessage => ({
  id: `message-${input.role}-${input.content ?? ""}`,
  content: "",
  timestamp: "2026-07-17T10:00:00.000Z",
  ...input,
});

const userMessage = message({
  role: "user",
  content: "Fix the build",
  meta: { kind: "user", state: "read" },
});
const assistantDraft = message({
  role: "assistant",
  content: "Working",
  meta: { kind: "assistant", isFinal: false },
});
const assistantFinal = message({
  role: "assistant",
  content: "Done",
  meta: { kind: "assistant", isFinal: true },
});
const assistantFinalWithoutContent = message({
  id: "assistant-final-empty",
  role: "assistant",
  content: "",
  meta: { kind: "assistant", isFinal: true },
});
const toolOutput = message({
  role: "tool",
  meta: {
    kind: "tool",
    partId: "part-1",
    callId: "call-1",
    tool: "bash",
    toolType: "bash",
    status: "completed",
  },
});
const manualCompactionMessage = message({
  role: "user",
  content: "/compact",
  meta: { kind: "user", state: "read" },
});
const compactionNotice = message({
  role: "system",
  content: "Session compacted.",
  meta: {
    kind: "session_notice",
    tone: "info",
    reason: "session_compacted",
    title: "Compacted",
    compactionStatus: "completed",
  },
});
const runningCompactionNotice = message({
  role: "system",
  content: "Session compaction started.",
  meta: {
    kind: "session_notice",
    tone: "info",
    reason: "session_compacted",
    title: "Compacting",
    compactionStatus: "running",
  },
});

const resumableDescriptor = {
  ...OPENCODE_RUNTIME_DESCRIPTOR,
  capabilities: {
    ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
    sessionLifecycle: {
      ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
      supportsInterruptedTurnResume: true,
    },
  },
};
const nonResumableDescriptor = {
  ...resumableDescriptor,
  capabilities: {
    ...resumableDescriptor.capabilities,
    sessionLifecycle: {
      ...resumableDescriptor.capabilities.sessionLifecycle,
      supportsInterruptedTurnResume: false,
    },
  },
};

describe("tool-only turns", () => {
  test("treat a final assistant message without content as settled", () => {
    const messages = [userMessage, toolOutput, assistantFinalWithoutContent];

    expect(hasUnfinishedLatestTurn(messages)).toBe(false);
    expect(hasSettledLatestTurn(messages)).toBe(true);
  });

  test("reports an unfinished turn while no final assistant message exists", () => {
    const messages = [userMessage, toolOutput];

    expect(hasUnfinishedLatestTurn(messages)).toBe(true);
    expect(hasSettledLatestTurn(messages)).toBe(false);
  });
});

describe("hasUnfinishedLatestTurn", () => {
  test("reports an unfinished turn for a trailing user message", () => {
    expect(hasUnfinishedLatestTurn([assistantFinal, userMessage])).toBe(true);
  });

  test("reports an unfinished turn for a partial assistant reply after tool output", () => {
    expect(hasUnfinishedLatestTurn([userMessage, toolOutput, assistantDraft])).toBe(true);
  });

  test("ignores tool output, notices, and earlier turns", () => {
    expect(hasUnfinishedLatestTurn([])).toBe(false);
    expect(hasUnfinishedLatestTurn([userMessage, assistantFinal, toolOutput])).toBe(false);
    expect(
      hasUnfinishedLatestTurn([userMessage, assistantFinal, userMessage, assistantFinal]),
    ).toBe(false);
  });

  test("treats a system notice after an unfinished turn as a continuation candidate", () => {
    expect(
      hasUnfinishedLatestTurn([userMessage, message({ role: "system", content: "Interrupted" })]),
    ).toBe(true);
  });

  test("treats wake-turn drafts and usage-limit errors after an earlier final reply as unfinished", () => {
    const usageLimitError = message({
      role: "system",
      content: "You've hit your weekly limit · resets 6pm (Europe/Paris)",
      meta: {
        kind: "session_notice",
        tone: "error",
        reason: "session_error",
        title: "Error",
        usageLimit: { resetsAtEpochMs: 1795712400000 },
      },
    });
    const sendFailureError = message({
      role: "system",
      content: "Could not deliver message.",
      meta: {
        kind: "session_notice",
        tone: "error",
        reason: "session_error",
        title: "Error",
      },
    });

    expect(hasUnfinishedLatestTurn([userMessage, assistantFinal, usageLimitError])).toBe(true);
    expect(hasUnfinishedLatestTurn([userMessage, assistantFinal, toolOutput, assistantDraft])).toBe(
      true,
    );
    expect(
      hasUnfinishedLatestTurn([
        userMessage,
        assistantFinal,
        toolOutput,
        assistantDraft,
        usageLimitError,
      ]),
    ).toBe(true);
    expect(hasUnfinishedLatestTurn([userMessage, assistantFinal, sendFailureError])).toBe(false);
    expect(
      hasUnfinishedLatestTurn([
        userMessage,
        assistantFinal,
        message({
          role: "assistant",
          content: "",
          meta: {
            kind: "subagent",
            partId: "subagent-1",
            correlationKey: "call-bg-1",
            status: "completed",
          },
        }),
      ]),
    ).toBe(false);
    expect(
      hasUnfinishedLatestTurn([userMessage, assistantFinal, usageLimitError, assistantFinal]),
    ).toBe(false);
  });
});

describe("canResumeInterruptedTurn", () => {
  test("requires an inactive session, a capability, and an unfinished turn", () => {
    expect(
      canResumeInterruptedTurn({
        awaitsTurn: false,
        activityState: "error",
        messages: [userMessage],
        runtimeDescriptor: resumableDescriptor,
      }),
    ).toBe(true);
  });

  test("rejects active sessions", () => {
    for (const activityState of ["starting", "running", "waiting_input"] as const) {
      expect(
        canResumeInterruptedTurn({
          awaitsTurn: false,
          activityState,
          messages: [userMessage],
          runtimeDescriptor: resumableDescriptor,
        }),
      ).toBe(false);
    }
  });

  test("rejects a runtime without the capability and an unknown descriptor", () => {
    expect(
      canResumeInterruptedTurn({
        awaitsTurn: false,
        activityState: "idle",
        messages: [userMessage],
        runtimeDescriptor: nonResumableDescriptor,
      }),
    ).toBe(false);
    expect(
      canResumeInterruptedTurn({
        awaitsTurn: false,
        activityState: "idle",
        messages: [userMessage],
        runtimeDescriptor: null,
      }),
    ).toBe(false);
  });

  test("rejects a finished transcript", () => {
    expect(
      canResumeInterruptedTurn({
        awaitsTurn: false,
        activityState: "idle",
        messages: [userMessage, assistantFinal],
        runtimeDescriptor: resumableDescriptor,
      }),
    ).toBe(false);
  });
});

describe("manual session compaction", () => {
  test("settles a manual compaction request only after its completed notice", () => {
    expect(hasUnfinishedLatestTurn([manualCompactionMessage, compactionNotice])).toBe(false);
    expect(hasSettledLatestTurn([manualCompactionMessage, compactionNotice])).toBe(true);
    expect(hasUnfinishedLatestTurn([manualCompactionMessage])).toBe(true);
    expect(hasSettledLatestTurn([manualCompactionMessage])).toBe(false);
    expect(hasUnfinishedLatestTurn([manualCompactionMessage, runningCompactionNotice])).toBe(true);
  });

  test("offers Resume for a typed /compact prompt without a compaction notice", () => {
    expect(
      canResumeInterruptedTurn({
        awaitsTurn: false,
        activityState: "idle",
        messages: [manualCompactionMessage],
        runtimeDescriptor: resumableDescriptor,
      }),
    ).toBe(true);
  });

  test("keeps an unfinished normal turn resumable after a compaction notice", () => {
    for (const runtimeDescriptor of [CODEX_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR]) {
      expect(
        canResumeInterruptedTurn({
          awaitsTurn: false,
          activityState: "idle",
          messages: [userMessage, compactionNotice],
          runtimeDescriptor,
        }),
      ).toBe(true);
    }
  });
});

describe("a message whose turn the host did not report yet", () => {
  const facts = {
    status: "idle" as const,
    runtimeStatusMessage: null,
    pendingUserMessageStartedAt: undefined,
    foregroundTurnActive: false,
    runningTurnModel: undefined,
    statusUnavailableReason: undefined,
    pendingApprovals: [],
    pendingQuestions: [],
    executionEpisodeId: "earlier-turn",
  };

  test("does not offer Resume until the host reports the turn", () => {
    const taken = projectSessionTranscriptActivity(facts, {
      type: "user_message",
      sessionRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "claude",
        workingDirectory: "/repo",
        externalSessionId: "session-1",
      },
      externalSessionId: "session-1",
      timestamp: "2026-10-24T10:00:00.000Z",
      messageId: "queued-message",
      message: "Fix the build",
      parts: [],
      state: "read",
    });
    const canResume = (session: Parameters<typeof isAwaitingReportedTurn>[0]) =>
      canResumeInterruptedTurn({
        awaitsTurn: isAwaitingReportedTurn(session),
        activityState: "idle",
        messages: [userMessage],
        runtimeDescriptor: resumableDescriptor,
      });
    expect(canResume(taken)).toBe(false);
    expect(canResume({ ...taken, executionEpisodeId: "new-turn" })).toBe(true);
    expect(canResume(facts)).toBe(true);
  });

  test("a sent message without an answer is not an interrupted turn", () => {
    const sent = buildPendingUserMessage({
      submissionId: "send-1",
      parts: [{ kind: "text", text: "Fix the build" }],
      model: null,
      isSteer: false,
    });
    expect(hasUnfinishedLatestTurn([userMessage, assistantFinal, sent])).toBe(false);
  });
});
