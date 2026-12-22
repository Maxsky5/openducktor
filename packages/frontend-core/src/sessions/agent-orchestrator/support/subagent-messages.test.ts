import { describe, expect, test } from "bun:test";
import type { AgentChatMessage } from "../../../types/agent-orchestrator";
import { createSessionMessagesState } from "./messages";
import { appendHistorySubagentMessage, upsertSubagentMessage } from "./subagent-messages";

type SubagentMessage = AgentChatMessage & {
  role: "system";
  meta: Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "subagent" }>;
};

const makeSubagentMessage = (
  input: Partial<SubagentMessage["meta"]> & {
    correlationKey: string;
    status: SubagentMessage["meta"]["status"];
  },
): SubagentMessage => {
  const meta: SubagentMessage["meta"] = {
    kind: "subagent",
    partId: input.partId ?? "subagent-part",
    correlationKey: input.correlationKey,
    status: input.status,
  };
  if (input.agent) {
    meta.agent = input.agent;
  }
  if (input.prompt) {
    meta.prompt = input.prompt;
  }
  if (input.description) {
    meta.description = input.description;
  }
  if (input.externalSessionId) {
    meta.externalSessionId = input.externalSessionId;
  }
  if (input.startedAtMs !== undefined) {
    meta.startedAtMs = input.startedAtMs;
  }
  if (input.endedAtMs !== undefined) {
    meta.endedAtMs = input.endedAtMs;
  }

  return {
    id: `subagent:${input.correlationKey}`,
    role: "system",
    content: input.description ?? "Subagent activity",
    timestamp: "2026-02-22T08:00:02.000Z",
    meta,
  };
};

const expectOnlySubagentStatus = (
  messages: AgentChatMessage[],
  status: SubagentMessage["meta"]["status"],
): void => {
  expect(messages).toHaveLength(1);
  expect(messages[0]?.meta?.kind).toBe("subagent");
  if (messages[0]?.meta?.kind !== "subagent") {
    throw new Error("Expected subagent metadata");
  }
  expect(messages[0].meta.status).toBe(status);
};

const expectMergedSubagentStatus = ({
  existingStatus,
  incomingStatus,
  expectedStatus,
}: {
  existingStatus: SubagentMessage["meta"]["status"];
  incomingStatus: SubagentMessage["meta"]["status"];
  expectedStatus: SubagentMessage["meta"]["status"];
}): void => {
  const messages: AgentChatMessage[] = [
    makeSubagentMessage({
      correlationKey: "part:m1:p-subagent",
      status: existingStatus,
      agent: "build",
      prompt: "Review changes",
      description: `Review ${existingStatus}`,
    }),
  ];

  appendHistorySubagentMessage(
    messages,
    makeSubagentMessage({
      correlationKey: "part:m1:p-subagent",
      status: incomingStatus,
      agent: "build",
      prompt: "Review changes",
      description: `Review ${incomingStatus}`,
    }),
  );

  expectOnlySubagentStatus(messages, expectedStatus);
};

describe("appendHistorySubagentMessage", () => {
  test("keeps running status when an older pending row arrives", () => {
    expectMergedSubagentStatus({
      existingStatus: "running",
      incomingStatus: "pending",
      expectedStatus: "running",
    });
  });

  test("keeps terminal status over later non-terminal history rows", () => {
    expectMergedSubagentStatus({
      existingStatus: "cancelled",
      incomingStatus: "running",
      expectedStatus: "cancelled",
    });
  });

  test("keeps error as the highest-precedence subagent status", () => {
    expectMergedSubagentStatus({
      existingStatus: "completed",
      incomingStatus: "error",
      expectedStatus: "error",
    });
  });

  test("keeps a completed subagent when a late cancelled update arrives", () => {
    const completed = makeSubagentMessage({
      correlationKey: "session:m1:session-child-1",
      status: "completed",
      externalSessionId: "session-child-1",
      startedAtMs: 100,
      endedAtMs: 300,
    });
    const messages: AgentChatMessage[] = [completed];

    appendHistorySubagentMessage(
      messages,
      makeSubagentMessage({
        correlationKey: "session:m1:session-child-1",
        status: "cancelled",
        externalSessionId: "session-child-1",
        endedAtMs: 9_000,
      }),
    );

    expectOnlySubagentStatus(messages, "completed");
    expect(messages[0]?.meta).toMatchObject({ startedAtMs: 100, endedAtMs: 300 });
  });

  test("merges an identified row into the earlier unidentified row", () => {
    const messages: AgentChatMessage[] = [
      makeSubagentMessage({
        correlationKey: "part:m1:p-subagent-running",
        status: "running",
        agent: "build",
        prompt: "Review changes",
        description: "Starting review",
        startedAtMs: 100,
      }),
    ];

    appendHistorySubagentMessage(
      messages,
      makeSubagentMessage({
        correlationKey: "session:m1:session-child-1",
        status: "completed",
        agent: "build",
        prompt: "Review changes",
        description: "Review completed",
        externalSessionId: "session-child-1",
        endedAtMs: 300,
      }),
    );

    expect(messages).toHaveLength(1);
    const [subagent] = messages;
    expect(subagent?.meta?.kind).toBe("subagent");
    if (subagent?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent metadata");
    }
    expect(subagent.id).toBe("subagent:session:m1:session-child-1");
    expect(subagent.meta.correlationKey).toBe("session:m1:session-child-1");
    expect(subagent.meta.externalSessionId).toBe("session-child-1");
    expect(subagent.meta.status).toBe("completed");
  });

  test("ignores a later unidentified duplicate once an identified row exists", () => {
    const messages: AgentChatMessage[] = [
      makeSubagentMessage({
        correlationKey: "session:m1:session-child-1",
        status: "completed",
        agent: "build",
        prompt: "Review changes",
        description: "Review completed",
        externalSessionId: "session-child-1",
      }),
    ];

    appendHistorySubagentMessage(
      messages,
      makeSubagentMessage({
        correlationKey: "part:m1:p-subagent-running",
        status: "running",
        agent: "build",
        prompt: "Review changes",
        description: "Starting review",
      }),
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]?.meta?.kind).toBe("subagent");
    if (messages[0]?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent metadata");
    }
    expect(messages[0].meta.correlationKey).toBe("session:m1:session-child-1");
    expect(messages[0].meta.externalSessionId).toBe("session-child-1");
    expect(messages[0].meta.status).toBe("completed");
  });
});

describe("upsertSubagentMessage", () => {
  test("keeps the launch description across lifecycle updates", () => {
    const running = makeSubagentMessage({
      correlationKey: "claude-subagent:parent-thread:child-thread",
      externalSessionId: "child-thread",
      status: "running",
      description: "Inspect authentication",
      startedAtMs: 100,
    });
    const messages = upsertSubagentMessage({
      owner: {
        externalSessionId: "parent-thread",
        messages: createSessionMessagesState("parent-thread", [running]),
      },
      incomingMeta: {
        kind: "subagent",
        partId: "child-thread",
        correlationKey: "claude-subagent:parent-thread:child-thread",
        externalSessionId: "child-thread",
        status: "completed",
        description: "Authentication review complete",
        startedAtMs: 100,
        endedAtMs: 300,
      },
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(messages.items).toHaveLength(1);
    expect(messages.items[0]).toMatchObject({
      content: "Subagent (subagent): Inspect authentication",
      meta: {
        kind: "subagent",
        status: "completed",
        description: "Inspect authentication",
      },
    });
  });

  test("accepts a running lifecycle that starts after the previous completion", () => {
    const completed = makeSubagentMessage({
      correlationKey: "codex-subagent:parent-thread:child-thread",
      externalSessionId: "child-thread",
      status: "completed",
      startedAtMs: 100,
      endedAtMs: 200,
    });
    const messages = upsertSubagentMessage({
      owner: {
        externalSessionId: "parent-thread",
        messages: createSessionMessagesState("parent-thread", [completed]),
      },
      incomingMeta: {
        kind: "subagent",
        partId: "child-thread",
        correlationKey: "codex-subagent:parent-thread:child-thread",
        externalSessionId: "child-thread",
        status: "running",
        startedAtMs: 300,
      },
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(messages.items).toHaveLength(1);
    expect(messages.items[0]?.meta).toMatchObject({
      kind: "subagent",
      externalSessionId: "child-thread",
      status: "running",
      startedAtMs: 300,
    });
    expect(messages.items[0]?.meta).not.toHaveProperty("endedAtMs");
    expect(messages.items[0]?.meta).not.toHaveProperty("error");
  });

  test("keeps a restarted lifecycle running when the previous completion arrives late", () => {
    const restarted = makeSubagentMessage({
      correlationKey: "codex-subagent:parent-thread:child-thread",
      externalSessionId: "child-thread",
      status: "running",
      startedAtMs: 300,
    });
    const messages = upsertSubagentMessage({
      owner: {
        externalSessionId: "parent-thread",
        messages: createSessionMessagesState("parent-thread", [restarted]),
      },
      incomingMeta: {
        kind: "subagent",
        partId: "child-thread",
        correlationKey: "codex-subagent:parent-thread:child-thread",
        externalSessionId: "child-thread",
        status: "error",
        error: "Previous run failed",
        startedAtMs: 100,
        endedAtMs: 200,
      },
      timestamp: "2026-02-22T08:00:02.000Z",
    });

    expect(messages.items).toHaveLength(1);
    expect(messages.items[0]?.meta).toMatchObject({
      kind: "subagent",
      externalSessionId: "child-thread",
      status: "running",
      startedAtMs: 300,
    });
    expect(messages.items[0]?.meta).not.toHaveProperty("endedAtMs");
    expect(messages.items[0]?.meta).not.toHaveProperty("error");
  });

  test("does not backdate an active restart from older running history", () => {
    const restarted = makeSubagentMessage({
      correlationKey: "codex-subagent:parent-thread:child-thread",
      externalSessionId: "child-thread",
      status: "running",
      startedAtMs: 300,
    });
    const messages = upsertSubagentMessage({
      owner: {
        externalSessionId: "parent-thread",
        messages: createSessionMessagesState("parent-thread", [restarted]),
      },
      incomingMeta: {
        kind: "subagent",
        partId: "child-thread",
        correlationKey: "codex-subagent:parent-thread:child-thread",
        externalSessionId: "child-thread",
        status: "running",
        startedAtMs: 100,
      },
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(messages.items[0]?.meta).toMatchObject({ status: "running", startedAtMs: 300 });
  });
});
