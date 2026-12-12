import { describe, expect, test } from "bun:test";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { createSubagentMessage } from "../agent-orchestrator/support/subagent-messages";
import { createAgentSessionFixture } from "../../test-support/shared-test-fixtures";
import { buildAgentChatTranscriptModel } from "../transcript/agent-chat-transcript-model";
import {
  createReadonlyTranscriptSession,
  mergeReadonlyRuntimeHistory,
} from "./readonly-transcript-session";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

type SystemHistoryMessage = Extract<AgentSessionHistoryMessage, { role: "system" }>;

const createHistoryMessage = (): AgentSessionHistoryMessage => ({
  messageId: "message-1",
  role: "user",
  timestamp: "2026-02-22T12:00:00.000Z",
  text: "Inspect this",
  displayParts: [],
  state: "read",
  parts: [],
});

describe("createReadonlyTranscriptSession", () => {
  test("keeps transcript routing out of rendered session data", () => {
    const sessionScope = {
      kind: "workflow" as const,
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "spec" as const,
    };

    const session = createReadonlyTranscriptSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo",
      sessionScope,
      history: [createHistoryMessage()],
    });

    expect("sessionScope" in session).toBe(false);
  });

  test("versions readonly transcripts when a system notice changes to a fork boundary", () => {
    const noticeBase: Omit<SystemHistoryMessage, "notice"> = {
      messageId: "boundary-1",
      role: "system" as const,
      timestamp: "2026-07-10T12:00:00.000Z",
      text: "Transcript boundary",
      parts: [],
    };
    const compacted = createReadonlyTranscriptSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      history: [
        {
          ...noticeBase,
          notice: {
            tone: "info",
            reason: "session_compacted",
            title: "Transcript boundary",
          },
        },
      ],
    });
    const forked = createReadonlyTranscriptSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      history: [
        {
          ...noticeBase,
          notice: {
            tone: "info",
            reason: "session_forked",
            title: "Transcript boundary",
            parentExternalSessionId: "parent-thread",
          },
        },
      ],
    });

    expect(forked.messages.version).not.toBe(compacted.messages.version);
  });

  test("maps a running compaction from runtime history to a compaction row", () => {
    const session = createReadonlyTranscriptSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
      history: [
        {
          messageId: "compact-1",
          role: "system",
          timestamp: "2026-10-25T12:00:00.000Z",
          text: "Session compaction is running.",
          notice: {
            tone: "info",
            reason: "session_compacted",
            title: "Session compaction",
            compactionStatus: "running",
          },
          parts: [],
        },
      ],
    });

    const model = buildAgentChatTranscriptModel(session, { showThinkingMessages: true });

    expect(model.rows).toEqual([
      expect.objectContaining({ kind: "compaction", status: "running", context: null }),
    ]);
  });

  test("versions readonly transcripts when timestamp accuracy changes", () => {
    const exact = createReadonlyTranscriptSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      history: [createHistoryMessage()],
    });
    const approximate = createReadonlyTranscriptSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      history: [{ ...createHistoryMessage(), timestampIsApproximate: true }],
    });

    expect(approximate.messages.version).not.toBe(exact.messages.version);
  });

  test("versions system context messages without a notice", () => {
    expect(() =>
      createReadonlyTranscriptSession({
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        history: [
          {
            messageId: "system-context-1",
            role: "system",
            timestamp: "2026-07-10T12:00:00.000Z",
            text: "System context",
            parts: [],
          },
        ],
      }),
    ).not.toThrow();
  });

  test("merges runtime and history subagent rows by child session identity", () => {
    const emptySession = createAgentSessionFixture({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "parent-thread",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionAssociation: { kind: "unbound" },
      historyLoadState: "loading",
      messages: createSessionMessagesState("parent-thread"),
    });
    const liveSubagent = createSubagentMessage({
      timestamp: "2026-07-10T12:00:01.000Z",
      meta: {
        kind: "subagent",
        partId: "session:child-thread",
        correlationKey: "session:child-thread",
        externalSessionId: "child-thread",
        prompt: "Inspect the repository",
        status: "running",
      },
    });
    const liveSession = {
      ...emptySession,
      messages: createSessionMessagesState("parent-thread", [liveSubagent], 1),
    };
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "assistant-1",
        role: "assistant",
        timestamp: "2026-07-10T12:00:00.000Z",
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "assistant-1",
            partId: "spawn-1",
            correlationKey: "codex-subagent:parent-thread:child-thread",
            externalSessionId: "child-thread",
            prompt: "Inspect the repository",
            status: "completed",
          },
        ],
      },
    ];

    const merged = mergeReadonlyRuntimeHistory(liveSession, history);
    const subagents = merged.messages.items.filter(
      (message) => message.role === "system" && message.meta?.kind === "subagent",
    );

    expect(subagents).toHaveLength(1);
    expect(subagents[0]?.meta).toMatchObject({
      kind: "subagent",
      externalSessionId: "child-thread",
      status: "completed",
    });
  });

  test("projects a background question for a history-only session", () => {
    const question = {
      requestId: "question-1",
      blocking: false,
      questions: [
        {
          header: "Environment",
          question: "Which environment?",
          options: [
            { label: "Staging", description: "Staging" },
            { label: "Production", description: "Production" },
          ],
        },
      ],
    };
    const session = createReadonlyTranscriptSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      history: [
        {
          messageId: "question-1",
          role: "assistant",
          timestamp: "2026-09-19T10:00:00.000Z",
          text: "Which environment?",
          parts: [],
          questionRequest: question,
        },
      ],
    });

    expect(session.messages.items).toEqual([]);
    expect(session.pendingQuestions).toEqual([question]);
  });

  test("keeps live question state when read-only history is stale", () => {
    const question = {
      requestId: "question-stale",
      blocking: false,
      questions: [
        {
          header: "Environment",
          question: "Which environment?",
          options: [
            { label: "Staging", description: "Staging" },
            { label: "Production", description: "Production" },
          ],
        },
      ],
    };
    const session = createAgentSessionFixture({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionAssociation: { kind: "unbound" },
      livePresence: "present",
      historyLoadState: "loaded",
      messages: createSessionMessagesState("session-1"),
    });

    const merged = mergeReadonlyRuntimeHistory(session, [
      {
        messageId: "question-stale",
        role: "assistant",
        timestamp: "2026-09-19T10:00:00.000Z",
        text: "Which environment?",
        parts: [],
        questionRequest: question,
      },
    ]);

    expect(merged.pendingQuestions).toEqual([]);
  });

  test("preserves a background question that arrives while history loads", () => {
    const question = {
      requestId: "question-live",
      blocking: false,
      questions: [
        {
          header: "Environment",
          question: "Which environment?",
          options: [
            { label: "Staging", description: "Staging" },
            { label: "Production", description: "Production" },
          ],
        },
      ],
    };
    const atReadStart = createAgentSessionFixture({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionAssociation: { kind: "unbound" },
    });
    const current = {
      ...atReadStart,
      pendingQuestions: [question],
    };

    const merged = mergeReadonlyRuntimeHistory(current, []);

    expect(merged.pendingQuestions).toEqual([question]);
  });
});
