import { describe, expect, test } from "bun:test";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";
import { resolveAgentChatTranscriptPresentation } from "./agent-chat-transcript-presentation";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

const createSession = (): AgentChatTranscriptSession => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
  activityState: null,
  runtimeStatusMessage: null,
  pendingQuestions: [],
  messages: createSessionMessagesState("session-1"),
});

describe("resolveAgentChatTranscriptPresentation", () => {
  test("shows earlier handoff messages and the retry action when active history fails", () => {
    const base = createSession();
    const retry = () => {};
    const earlier = {
      id: "source-message",
      role: "user" as const,
      content: "Earlier request",
      timestamp: "2026-01-01",
    };
    const session = {
      ...base,
      hasEarlierHandoffSegments: true as const,
      messages: createSessionMessagesState(base.externalSessionId, [earlier]),
    };
    const result = resolveAgentChatTranscriptPresentation({
      workspaceId: "workspace-1",
      sessionKey: agentSessionIdentityKey(session),
      session,
      target: session,
      state: { kind: "failed", message: "Active history failed" },
      notice: {
        kind: "session_failed",
        severity: "error",
        title: "Cannot load history",
        description: "Active history failed",
        action: { label: "Retry", onAction: retry },
      },
    });
    expect(result.kind).toBe("session");
    expect(result.session?.messages.items).toEqual([earlier]);
    expect(result.notice?.action?.onAction).toBe(retry);
  });
  test("passes a caller-supplied transcript target through unchanged", () => {
    const session = createSession();
    const target = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "external-route",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/routed-worktree",
      sessionScope: {
        kind: "workflow" as const,
        workspaceId: "workspace-1",
        taskId: "opaque-task",
        role: "qa" as const,
      },
    };

    const presentation = resolveAgentChatTranscriptPresentation({
      workspaceId: "workspace-1",
      sessionKey: agentSessionIdentityKey(session),
      session,
      target,
      state: { kind: "visible" },
      notice: null,
    });

    expect(presentation).toMatchObject({
      kind: "session",
      session,
      target,
      shouldResetWindow: false,
    });
    expect(presentation.target).toBe(target);
  });

  test("hides and resets transcript rows while the caller loads history", () => {
    const session = createSession();
    const notice = {
      kind: "session_loading" as const,
      severity: "loading" as const,
      title: "Loading archive",
      description: "The caller is loading the selected archive.",
    };

    const presentation = resolveAgentChatTranscriptPresentation({
      workspaceId: "workspace-1",
      sessionKey: agentSessionIdentityKey(session),
      session,
      target: session,
      state: { kind: "session_loading", reason: "history" },
      notice,
    });

    expect(presentation).toEqual({
      workspaceId: "workspace-1",
      kind: "empty",
      session: null,
      target: session,
      displayedSessionKey: agentSessionIdentityKey(session),
      shouldResetWindow: true,
      notice,
    });
  });

  test("keeps a visible session while its runtime starts", () => {
    const session = createSession();

    expect(
      resolveAgentChatTranscriptPresentation({
        workspaceId: "workspace-1",
        sessionKey: agentSessionIdentityKey(session),
        session,
        target: session,
        state: { kind: "runtime_waiting" },
        notice: null,
      }),
    ).toMatchObject({
      kind: "session",
      session,
      shouldResetWindow: false,
    });
  });

  test.each([
    { state: { kind: "empty", reason: "inactive" } as const, shouldResetWindow: false },
    { state: { kind: "failed", message: "History failed" } as const, shouldResetWindow: false },
    { state: { kind: "runtime_waiting" } as const, shouldResetWindow: false },
    { state: { kind: "visible" } as const, shouldResetWindow: false },
  ])(
    "returns an empty presentation for sessionless $state.kind state",
    ({ state, shouldResetWindow }) => {
      expect(
        resolveAgentChatTranscriptPresentation({
          workspaceId: "workspace-1",
          sessionKey: null,
          session: null,
          target: null,
          state,
          notice: null,
        }),
      ).toEqual({
        workspaceId: "workspace-1",
        kind: "empty",
        session: null,
        target: null,
        displayedSessionKey: null,
        shouldResetWindow,
        notice: null,
      });
    },
  );
});
