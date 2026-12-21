import { describe, expect, test } from "bun:test";
import type { SubagentRun } from "@openducktor/contracts";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { withSubagentContentOnly } from "./session-history-subagent-content";

const timestamp = "2026-12-21T08:00:00.000Z";

describe("withSubagentContentOnly", () => {
  test("keeps only the subagent parts of the messages that hold them", () => {
    const history: AgentSessionHistoryMessage[] = [
      { messageId: "system", role: "system", timestamp, text: "Prompt", parts: [] },
      {
        messageId: "user",
        role: "user",
        timestamp,
        text: "Review the code",
        displayParts: [{ kind: "text", text: "Review the code" }],
        state: "read",
        parts: [],
      },
      {
        messageId: "assistant",
        role: "assistant",
        timestamp,
        text: "I start a reviewer.",
        parts: [
          { kind: "text", messageId: "assistant", partId: "text", text: "Long", completed: true },
          {
            kind: "subagent",
            messageId: "assistant",
            partId: "subagent",
            correlationKey: "call:1",
            status: "running",
            externalSessionId: "child",
            startedAtMs: 1,
          },
        ],
      },
    ];

    expect(withSubagentContentOnly(history)).toEqual([
      {
        messageId: "assistant",
        role: "assistant",
        timestamp,
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "assistant",
            partId: "subagent",
            correlationKey: "call:1",
            status: "running",
            externalSessionId: "child",
            startedAtMs: 1,
          },
        ],
      },
    ]);
  });

  test("keeps the subagent runs that the host attached to the system prompt", () => {
    const run: SubagentRun = {
      subagentId: "sub-1",
      runId: "run-1",
      title: "Review",
      model: {
        runtimeKind: "claude",
        runtimeProfileId: "claude",
        providerId: "claude",
        modelId: "opus",
      },
      waitingFor: [],
      pendingInput: [],
      status: "succeeded",
      startedAt: timestamp,
      endedAt: "2026-12-21T08:00:45.000Z",
    };
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "system",
        role: "system",
        timestamp,
        text: "A long system prompt",
        parts: [],
        subagentRuns: [run],
      },
    ];

    expect(withSubagentContentOnly(history)).toEqual([
      { messageId: "system", role: "system", timestamp, text: "", parts: [], subagentRuns: [run] },
    ]);
  });
});
