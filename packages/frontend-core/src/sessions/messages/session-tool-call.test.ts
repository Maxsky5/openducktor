import { describe, expect, test } from "bun:test";
import {
  formatSessionLink,
  type ListSessionsResult,
  type PublicSessionEntry,
  type ReadSessionMessage,
  type ReadSessionResult,
  type SendSessionMessageResult,
  type WaitSessionReplyResult,
} from "@openducktor/contracts";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { previewLine, readSessionToolLine, sessionToolTargetKey } from "./session-tool-call";

const ADDRESS = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
const LINK = formatSessionLink(ADDRESS);
const ENTRY: PublicSessionEntry = {
  link: LINK,
  title: "Login decision",
  type: "chat",
  runtimeKind: "codex",
  status: "idle",
  lastActivityAt: "2026-12-06T10:00:00.000Z",
};

const call = (tool: string, overrides: Partial<ToolMeta>): ToolMeta => ({
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: `openducktor_${tool}`,
  toolType: "generic",
  status: "running",
  input: {},
  ...overrides,
});

/** A completed call with the JSON text of its result. */
type SessionToolResult =
  | ListSessionsResult
  | ReadSessionResult
  | SendSessionMessageResult
  | WaitSessionReplyResult;

const completed = (
  tool: string,
  input: NonNullable<ToolMeta["input"]>,
  result: SessionToolResult,
): ToolMeta => call(tool, { status: "completed", input, output: JSON.stringify(result) });

describe("readSessionToolLine", () => {
  test("shows a running send with its message and the session ID of the input", () => {
    const line = readSessionToolLine(
      call("odt_send_session_message", {
        input: { session: "chat:c-1", message: "Check the build.\nThen reply." },
      }),
    );
    expect(line).toMatchObject({
      kind: "send",
      name: "Message to agent",
      target: {
        address: null,
        sessionId: { kind: "workspace", workspaceSessionId: "c-1" },
        label: "chat:c-1",
      },
      message: { text: "Check the build.\nThen reply.", isCut: false },
      // The line shows that the call runs, so it has no status yet.
      status: null,
      detail: null,
    });
  });

  test("names the session of a completed send, its delivery, and why its queue is paused", () => {
    const line = readSessionToolLine(
      completed(
        "odt_send_session_message",
        { session: LINK, message: "Hi", mode: "steer" },
        { sendId: "send-1", delivery: "queued", queuePaused: "A turn failed" },
      ),
    );
    expect(line).toMatchObject({
      target: { address: ADDRESS, sessionId: null, label: LINK, title: null },
      status: { label: "Queued", tone: "pending" },
      detail: "Queue paused: A turn failed",
    });
  });

  test("shows the reply of a completed wait, and whether the host cut it", () => {
    const line = readSessionToolLine(
      completed(
        "odt_wait_session_reply",
        { session: LINK, sendId: "send-1" },
        {
          status: "completed",
          reply: { text: "Use OAuth.", messageId: "m-1", nextTextOffset: 4_000 },
          detail: "The reply is cut. Read the rest with odt_read_session.",
        },
      ),
    );
    expect(line).toMatchObject({
      kind: "reply",
      name: "Reply from agent",
      message: { text: "Use OAuth.", isCut: true },
      status: null,
      detail: null,
    });
  });

  test("says that a wait runs, and why a finished wait got no reply", () => {
    const running = readSessionToolLine(
      call("odt_wait_session_reply", { input: { session: LINK, sendId: "send-1" } }),
    );
    expect(running).toMatchObject({
      kind: "wait",
      isRunning: true,
      name: "Waiting for agent",
      status: null,
      message: null,
    });

    const stillWorking = readSessionToolLine(
      completed(
        "odt_wait_session_reply",
        { session: LINK, sendId: "send-1" },
        { status: "still_working", detail: "The turn still runs." },
      ),
    );
    expect(stillWorking).toMatchObject({
      kind: "wait",
      isRunning: false,
      name: "Waited for agent",
      status: { label: "Still working", tone: "muted" },
      detail: "The turn still runs.",
    });
  });

  test("ends a wait whose reply is empty, so it does not show as running", () => {
    const line = readSessionToolLine(
      completed(
        "odt_wait_session_reply",
        { session: LINK, sendId: "send-1" },
        { status: "completed", reply: { text: "  " } },
      ),
    );
    expect(line).toMatchObject({ kind: "wait", isRunning: false, status: null, message: null });
  });

  test("names a search by its text, and counts the sessions that it found", () => {
    const line = readSessionToolLine(
      completed(
        "odt_list_sessions",
        { query: "login" },
        { sessions: [ENTRY, ENTRY], nextCursor: "next", total: 5 },
      ),
    );
    expect(line).toMatchObject({
      kind: "list",
      name: "Search sessions",
      target: null,
      query: "login",
      count: "2 of 5 sessions",
    });
  });

  test("names a list without a search text", () => {
    expect(readSessionToolLine(call("odt_list_sessions", { input: {} }))).toMatchObject({
      name: "List sessions",
      query: null,
      count: null,
    });
  });

  test("names the session of a read and counts its messages", () => {
    const message: ReadSessionMessage = {
      sender: { kind: "user" },
      createdAt: "2026-12-06T10:00:00.000Z",
      text: "Hi",
    };
    const line = readSessionToolLine(
      completed(
        "odt_read_session",
        { session: "chat:c-1" },
        {
          session: ENTRY,
          messages: [message, message],
          beforePosition: null,
          afterPosition: null,
        },
      ),
    );
    expect(line).toMatchObject({
      kind: "read",
      name: "Read session",
      target: {
        address: ADDRESS,
        sessionId: null,
        label: "Login decision",
        title: "Login decision",
      },
      count: "2 messages",
    });
  });

  test("names a workspace list and counts its workspaces", () => {
    const line = readSessionToolLine(
      call("odt_list_workspaces", {
        status: "completed",
        output: JSON.stringify({
          workspaces: [
            { workspaceId: "front", name: "front" },
            { workspaceId: "back", name: "back" },
          ],
        }),
      }),
    );
    expect(line).toMatchObject({
      kind: "workspaces",
      name: "List workspaces",
      count: "2 workspaces",
    });
  });

  test("reads no line for other tools", () => {
    expect(readSessionToolLine(call("odt_read_task", {}))).toBeNull();
  });
});

describe("sessionToolTargetKey", () => {
  test("keeps the address of a link and resolves a session ID in the open workspace", () => {
    expect(
      sessionToolTargetKey(
        { address: ADDRESS, sessionId: null, label: "Plan", title: null },
        "ws-2",
      ),
    ).toEqual(ADDRESS);
    const sessionId = { kind: "workspace" as const, workspaceSessionId: "c-1" };
    expect(
      sessionToolTargetKey({ address: null, sessionId, label: "chat:c-1", title: null }, "ws-2"),
    ).toEqual({
      ...sessionId,
      workspaceId: "ws-2",
    });
    expect(
      sessionToolTargetKey({ address: null, sessionId, label: "chat:c-1", title: null }, null),
    ).toBeNull();
    expect(
      sessionToolTargetKey({ address: null, sessionId: null, label: "x", title: null }, "ws-2"),
    ).toBeNull();
  });
});

describe("previewLine", () => {
  test("gives the first line of a Markdown text without its marks", () => {
    expect(previewLine("\n## **Ready** to `ship`.\nMore")).toBe("Ready to ship.");
    expect(previewLine("- [x] _Done_")).toBe("[x] Done");
  });
});
