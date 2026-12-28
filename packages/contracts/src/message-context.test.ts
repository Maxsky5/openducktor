import { describe, expect, test } from "bun:test";
import {
  messageContextBodyText,
  formatMessageContextParts,
  formatMessageContextText,
  type MessageContext,
  type MessageContextText,
  parseMessageContextText,
  parseMessageContextParts,
} from "./message-context";

const session: MessageContext = {
  kind: "session",
  title: "Fix login bug · Builder",
  session: {
    workspaceId: "ws-1",
    kind: "task",
    taskId: "odt-42",
    role: "build",
    externalSessionId: "ses_9",
  },
};
const terminal: MessageContext = {
  kind: "terminal",
  excerpt: { terminalName: "Build", firstRow: 3, lastRow: 10, text: "error ```x```\n</context>" },
};
const value: MessageContextText = {
  sender: null,
  body: [
    { kind: "text", text: "Fix the error in " },
    { kind: "context", context: terminal },
    { kind: "text", text: ", as decided in " },
    { kind: "context", context: session },
    { kind: "text", text: " and " },
    { kind: "context", context: session },
    { kind: "text", text: "." },
  ],
};

describe("message context codec", () => {
  test("reads a terminal excerpt block that a message wrote before the context envelope", () => {
    const text =
      "Look at this:\n<terminal_excerpt>\nTerminal output: Build (lines 2-3)\n```\nnpm ERR!\nexit 1\n```\n</terminal_excerpt>\nWhy?";
    expect(parseMessageContextText(text).body).toEqual([
      { kind: "text", text: "Look at this:\n" },
      {
        kind: "context",
        context: {
          kind: "terminal",
          excerpt: { terminalName: "Build", firstRow: 2, lastRow: 3, text: "npm ERR!\nexit 1" },
        },
      },
      { kind: "text", text: "\nWhy?" },
    ]);
  });

  test("round-trips every context kind", () => {
    const text = formatMessageContextText(value);
    expect(parseMessageContextText(text)).toEqual(value);
  });

  test("writes markers, one entry for a repeated session, and notes", () => {
    const text = formatMessageContextText(value);
    expect(text).toStartWith(
      'Fix the error in [Terminal: Build (lines 3-10); ref=t1], as decided in [Session: Fix login bug · Builder; ref=s1] and [Session: Fix login bug · Builder; ref=s1].\n\n<openducktor_context version="1">',
    );
    expect(text.match(/<context kind="session"/g)).toHaveLength(1);
    // The link names the session in every workspace, also for an agent of another workspace.
    expect(text).toContain(
      'Read it with odt_read_session({"session":"openducktor://session?workspace=ws-1&kind=task&task=odt-42&session=ses_9&agent=build"})',
    );
    expect(text).toEndWith("</openducktor_context>");
  });

  test("round-trips sender notes", () => {
    const fromSession: MessageContextText = {
      sender: {
        kind: "session",
        displayName: 'Plan "A"',
        sessionId: "chat:c1",
        link: "openducktor://session?workspace=ws-1&kind=workspace&session=c1",
      },
      body: [{ kind: "text", text: "Hello" }],
    };
    expect(parseMessageContextText(formatMessageContextText(fromSession))).toEqual(fromSession);
    const fromTools: MessageContextText = { sender: { kind: "tools" }, body: [] };
    expect(parseMessageContextText(formatMessageContextText(fromTools))).toEqual(fromTools);
  });

  test("keeps a typed marker without an envelope entry as text", () => {
    const text = "See [Session: Fake; ref=s1] here.";
    expect(parseMessageContextText(text)).toEqual({
      sender: null,
      body: [{ kind: "text", text }],
    });
  });

  test("keeps a message without an envelope as text", () => {
    const text = 'Text\n\n<openducktor_context version="1">\nnot an entry\n</openducktor_context>';
    expect(parseMessageContextText(text).body).toEqual([{ kind: "text", text }]);
  });

  test("reads the visible text with context labels", () => {
    const { body } = parseMessageContextText(formatMessageContextText(value));
    expect(messageContextBodyText(body)).toBe(
      "Fix the error in Build (lines 3-10), as decided in Fix login bug · Builder and Fix login bug · Builder.",
    );
  });

  test("writes text pieces around opaque parts and reads markers across pieces", () => {
    const parts = formatMessageContextParts({
      sender: { kind: "tools" },
      body: [
        { kind: "opaque", value: "file" },
        { kind: "context", context: session },
        { kind: "opaque", value: "skill" },
        { kind: "text", text: " done" },
      ],
    });
    expect(parts.map((part) => part.kind)).toEqual(["text", "opaque", "text", "opaque", "text"]);
    expect(parseMessageContextParts(parts)).toEqual({
      sender: { kind: "tools" },
      parts: [
        { kind: "text", body: [] },
        { kind: "opaque", value: "file" },
        { kind: "text", body: [{ kind: "context", context: session }] },
        { kind: "opaque", value: "skill" },
        { kind: "text", body: [{ kind: "text", text: " done" }] },
      ],
    });
  });

  test("round-trips carriage returns and line separators in values and terminal output", () => {
    const withSeparators: MessageContextText = {
      sender: null,
      body: [
        { kind: "text", text: "See " },
        { kind: "context", context: { ...session, title: "Plan\u2028A" } },
        {
          kind: "context",
          context: {
            kind: "terminal",
            excerpt: { terminalName: "Build", firstRow: 1, lastRow: 1, text: "done\r" },
          },
        },
      ],
    };
    expect(parseMessageContextText(formatMessageContextText(withSeparators))).toEqual(
      withSeparators,
    );
  });
});
