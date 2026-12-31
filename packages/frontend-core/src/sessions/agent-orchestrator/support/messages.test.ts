import { describe, expect, test } from "bun:test";
import {
  createSessionMessagesFixture,
  imageUserMessage,
  type SessionMessagesFixtureInput,
  sessionMessageAt,
  sessionMessagesToArray,
} from "../../../test-support/session-message-test-helpers";
import type { AgentChatMessage } from "../../../types/agent-orchestrator";
import {
  areSessionMessagesSameRevision,
  createSessionMessagesState,
  findFirstChangedSessionMessageIndex,
  getSessionMessageAt,
  getSessionMessageCount,
  isFinalAssistantChatMessage,
  settleSentUserMessage,
  upsertSessionMessage,
  upsertUserSessionMessage,
} from "./messages";
import { buildPendingUserMessage } from "./pending-user-message";

const createSession = (messages: SessionMessagesFixtureInput) => ({
  externalSessionId: "session-1",
  messages: createSessionMessagesFixture("session-1", messages),
});

describe("agent-orchestrator/support/messages", () => {
  test("upserts messages by id", () => {
    const messages: AgentChatMessage[] = [
      {
        id: "m1",
        role: "system",
        content: "old",
        timestamp: "2026-02-22T08:00:00.000Z",
      },
    ];

    const appended = upsertSessionMessage(createSession(messages), {
      id: "m2",
      role: "system",
      content: "new",
      timestamp: "2026-02-22T08:00:01.000Z",
    });
    expect(getSessionMessageCount(createSession(appended))).toBe(2);

    const replaced = upsertSessionMessage(createSession(appended), {
      id: "m1",
      role: "system",
      content: "updated",
      timestamp: "2026-02-22T08:00:02.000Z",
    });
    expect(getSessionMessageCount(createSession(replaced))).toBe(2);
    expect(sessionMessageAt(createSession(replaced), 0)?.content).toBe("updated");
  });

  test("replaces a pending user message with its read message and never downgrades it", () => {
    const userMessage = (state: "pending" | "read"): AgentChatMessage => ({
      id: "u1",
      role: "user",
      content: "Hello",
      timestamp: "2026-02-22T08:00:00.000Z",
      meta: { kind: "user", state, parts: [{ kind: "text", text: "Hello" }] },
    });

    const read = upsertSessionMessage(createSession([userMessage("pending")]), userMessage("read"));
    const late = upsertSessionMessage(createSession(read), userMessage("pending"));

    for (const messages of [read, late]) {
      const session = createSession(messages);
      expect(getSessionMessageCount(session)).toBe(1);
      const message = sessionMessageAt(session, 0);
      expect(message?.meta?.kind === "user" ? message.meta.state : null).toBe("read");
    }
  });

  test("commits a revision when only timestamp accuracy changes", () => {
    const message: AgentChatMessage = {
      id: "m1",
      role: "system",
      content: "History item",
      timestamp: "2026-02-22T08:00:00.000Z",
      timestampIsApproximate: true,
    };
    const session = createSession(createSessionMessagesState("session-1", [message], 7));

    const { timestampIsApproximate: _approximate, ...exactMessage } = message;
    const updated = upsertSessionMessage(session, exactMessage);

    expect(updated.version).toBe(8);
    expect(updated.items[0]?.timestampIsApproximate).toBeUndefined();
  });

  test("confirms a pending synthetic Codex user message with the matching runtime message", () => {
    const session = createSession([
      {
        id: "codex-user-session-1-1",
        role: "user",
        content: "continue",
        timestamp: "2026-02-22T08:00:00.000Z",
      },
    ]);

    const updated = upsertUserSessionMessage(session, {
      id: "runtime-user-1",
      role: "user",
      content: "continue",
      timestamp: "2026-02-22T08:00:01.000Z",
    });

    expect(getSessionMessageCount(createSession(updated))).toBe(1);
    expect(sessionMessageAt(createSession(updated), 0)?.id).toBe("runtime-user-1");
  });

  test("matches a synthetic Codex user message by attachment identity", () => {
    const session = createSession([
      imageUserMessage({
        id: "codex-user-image-a",
        image: "a",
        timestamp: "2026-02-22T08:00:00.900Z",
      }),
      imageUserMessage({
        id: "codex-user-image-b",
        image: "b",
        timestamp: "2026-02-22T08:00:00.100Z",
      }),
    ]);

    const updated = upsertUserSessionMessage(
      session,
      imageUserMessage({
        id: "runtime-user-image-a",
        image: "a",
        timestamp: "2026-02-22T08:00:00.150Z",
      }),
    );

    expect(
      sessionMessagesToArray(createSession(updated)).map((message) => ({
        id: message.id,
        path:
          message.meta?.kind === "user" && message.meta.parts?.[1]?.kind === "attachment"
            ? message.meta.parts[1].attachment.path
            : undefined,
      })),
    ).toEqual([
      { id: "runtime-user-image-a", path: "/tmp/image-a.png" },
      { id: "codex-user-image-b", path: "/tmp/image-b.png" },
    ]);
  });

  test("keeps messages with different attachments distinct when timestamps match", () => {
    const timestamp = "2026-02-22T08:00:00.000Z";
    const session = createSession([
      imageUserMessage({
        id: "codex-user-image-a",
        image: "a",
        timestamp,
      }),
    ]);

    const updated = upsertUserSessionMessage(
      session,
      imageUserMessage({
        id: "runtime-user-image-b",
        image: "b",
        timestamp,
      }),
    );

    expect(sessionMessagesToArray(createSession(updated)).map((message) => message.id)).toEqual([
      "codex-user-image-a",
      "runtime-user-image-b",
    ]);
  });

  test("does not merge a repeated prompt into a previous real Codex user message", () => {
    const session = createSession([
      {
        id: "runtime-user-1",
        role: "user",
        content: "continue",
        timestamp: "2026-02-22T08:00:00.000Z",
      },
    ]);

    const updated = upsertUserSessionMessage(session, {
      id: "codex-user-session-1-2",
      role: "user",
      content: "continue",
      timestamp: "2026-02-22T08:00:01.000Z",
    });

    expect(sessionMessagesToArray(createSession(updated)).map((message) => message.id)).toEqual([
      "runtime-user-1",
      "codex-user-session-1-2",
    ]);
  });

  test("rejects messages owned by another session", () => {
    const messages = createSessionMessagesState("session-2");

    expect(() => getSessionMessageCount({ externalSessionId: "session-1", messages })).toThrow(
      "belong to 'session-2'",
    );
  });

  test("compares message states through the canonical revision contract", () => {
    const messages = [
      {
        id: "m1",
        role: "user" as const,
        content: "Question",
        timestamp: "2026-02-22T08:00:00.000Z",
      },
    ];
    const first = createSessionMessagesState("session-1", messages, 3);
    const equivalent = createSessionMessagesState("session-1", messages, 3);
    const nextVersion = createSessionMessagesState("session-1", messages, 4);
    const nextCount = createSessionMessagesState(
      "session-1",
      [
        ...messages,
        {
          id: "m2",
          role: "assistant" as const,
          content: "Answer",
          timestamp: "2026-02-22T08:00:01.000Z",
        },
      ],
      3,
    );

    expect(
      areSessionMessagesSameRevision(
        { externalSessionId: "session-1", messages: first },
        { externalSessionId: "session-1", messages: equivalent },
      ),
    ).toBe(true);
    expect(
      areSessionMessagesSameRevision(
        { externalSessionId: "session-1", messages: first },
        { externalSessionId: "session-1", messages: nextVersion },
      ),
    ).toBe(false);
    expect(
      areSessionMessagesSameRevision(
        { externalSessionId: "session-1", messages: first },
        { externalSessionId: "session-1", messages: nextCount },
      ),
    ).toBe(false);
  });

  test("detects final assistant chat messages", () => {
    expect(
      isFinalAssistantChatMessage({
        id: "assistant-final",
        role: "assistant",
        content: "done",
        timestamp: "2026-02-22T08:00:00.000Z",
        meta: {
          kind: "assistant",
          agentRole: "build",
          isFinal: true,
        },
      }),
    ).toBe(true);

    expect(
      isFinalAssistantChatMessage({
        id: "assistant-streaming",
        role: "assistant",
        content: "still going",
        timestamp: "2026-02-22T08:00:01.000Z",
        meta: {
          kind: "assistant",
          agentRole: "build",
          isFinal: false,
        },
      }),
    ).toBe(false);
  });

  test("finds the final changed message index for tail-only message updates", () => {
    const previousSession = createSession(
      Array.from({ length: 400 }, (_, index) => ({
        id: `message-${index}`,
        role: "assistant" as const,
        content: `Message ${index}`,
        timestamp: `2026-02-22T08:${String(index % 60).padStart(2, "0")}:00.000Z`,
        meta: {
          kind: "assistant" as const,
          agentRole: "build" as const,
          isFinal: true,
        },
      })),
    );
    const previousMessages = previousSession.messages;
    const nextMessages = sessionMessagesToArray(previousSession);
    const lastMessage = getSessionMessageAt(previousSession, 399);
    if (!lastMessage) {
      throw new Error("Expected last message fixture");
    }

    nextMessages[399] = {
      ...lastMessage,
      content: "Updated final message",
    };

    expect(
      findFirstChangedSessionMessageIndex(previousMessages, {
        ...previousSession,
        messages: createSessionMessagesState(previousSession.externalSessionId, nextMessages),
      }),
    ).toBe(399);
  });

  test("finds the append point when new messages are added", () => {
    const previousSession = createSession([
      {
        id: "message-0",
        role: "assistant",
        content: "Message 0",
        timestamp: "2026-02-22T08:00:00.000Z",
      },
      {
        id: "message-1",
        role: "assistant",
        content: "Message 1",
        timestamp: "2026-02-22T08:01:00.000Z",
      },
      {
        id: "message-2",
        role: "assistant",
        content: "Message 2",
        timestamp: "2026-02-22T08:02:00.000Z",
      },
      {
        id: "message-3",
        role: "assistant",
        content: "Message 3",
        timestamp: "2026-02-22T08:03:00.000Z",
      },
    ]);
    const previousMessages = previousSession.messages;
    const nextMessages = [
      ...sessionMessagesToArray(previousSession),
      {
        id: "message-4",
        role: "assistant" as const,
        content: "Message 4",
        timestamp: "2026-02-22T08:04:00.000Z",
      },
    ];

    expect(
      findFirstChangedSessionMessageIndex(previousMessages, {
        ...previousSession,
        messages: createSessionMessagesState(previousSession.externalSessionId, nextMessages),
      }),
    ).toBe(4);
  });
});

describe("the row of a sent message", () => {
  const sent = (text: string, isSteer = false) =>
    buildPendingUserMessage({
      submissionId: "send-1",
      parts: [{ kind: "text", text }],
      model: null,
      isSteer,
    });
  const reported = (
    id: string,
    content: string,
    meta: Partial<Extract<AgentChatMessage["meta"], { kind: "user" }>> = {},
  ) => ({
    id,
    role: "user" as const,
    content,
    timestamp: "2026-02-22T08:00:01.000Z",
    meta: { kind: "user" as const, state: "read" as const, ...meta },
  });
  const rows = (messages: SessionMessagesFixtureInput) =>
    sessionMessagesToArray(createSession(messages));

  test("takes the reported message in place and keeps the submission ID", () => {
    const messages = upsertUserSessionMessage(
      createSession([sent("Hello")]),
      reported("native", "Hello", { submissionId: "send-1" }),
    );
    expect(rows(messages)).toMatchObject([
      { id: "native", content: "Hello", meta: { submissionId: "send-1", state: "read" } },
    ]);
    expect(rows(messages)[0]?.meta).not.toHaveProperty("unconfirmed");
  });

  test("replaces a copy that a history read added first", () => {
    const messages = upsertUserSessionMessage(
      createSession([sent("Hello"), reported("native", "Hello")]),
      reported("native", "Hello", { submissionId: "send-1" }),
    );
    expect(rows(messages).map(({ id }) => id)).toEqual(["native"]);
  });

  test("matches a report without a submission ID by its content", () => {
    const session = createSession([sent("Hello")]);
    expect(rows(upsertUserSessionMessage(session, reported("native", "Hello")))).toHaveLength(1);
    expect(rows(upsertUserSessionMessage(session, reported("other", "Bye")))).toHaveLength(2);
  });

  test("matches a waiting report only with a steer of this client", () => {
    const waiting = reported("native", "Steer text of the runtime", { state: "pending" });
    expect(rows(upsertUserSessionMessage(createSession([sent("Hello", true)]), waiting))).toEqual([
      expect.objectContaining({ id: "native" }),
    ]);
    expect(rows(upsertUserSessionMessage(createSession([sent("Hello")]), waiting))).toHaveLength(2);
  });

  test("keeps the local file of an attachment, so its preview stays", () => {
    const file = new File(["png"], "shot.png", { type: "image/png" });
    const attachment = { id: "a", name: "shot.png", kind: "image", mime: "image/png" } as const;
    const shownAttachment = { ...attachment, path: "", file };
    const row = buildPendingUserMessage({
      submissionId: "send-1",
      parts: [{ kind: "attachment", attachment: shownAttachment }],
      model: null,
      isSteer: false,
    });
    const [confirmed] = rows(
      upsertUserSessionMessage(
        createSession([row]),
        reported("native", row.content, {
          submissionId: "send-1",
          parts: [{ kind: "attachment", attachment: { ...attachment, path: "/staged/shot.png" } }],
        }),
      ),
    );
    const part = confirmed?.meta?.kind === "user" ? confirmed.meta.parts?.[0] : undefined;
    expect(part).toMatchObject({
      kind: "attachment",
      attachment: { path: "/staged/shot.png", file },
    });
  });

  test("settles with the accepted ID, or goes away without one", () => {
    const session = createSession([sent("Hello")]);
    expect(rows(settleSentUserMessage(session, "send-1", "native")).map(({ id }) => id)).toEqual([
      "native",
    ]);
    expect(rows(settleSentUserMessage(session, "send-1", null))).toEqual([]);
    expect(settleSentUserMessage(session, "another-send", null)).toBe(session.messages);
  });
});
