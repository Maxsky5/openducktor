import { describe, expect, test } from "bun:test";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import type { SessionToolLine } from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import {
  type AgentParty,
  agentPartyTitle,
  noReplySummary,
  previewLine,
  readExchangeReply,
  replyLineLabel,
  sentLineLabel,
} from "./agent-message-label";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const line = (fields: Partial<SessionToolLine>): SessionToolLine => ({
  kind: "wait",
  name: "Waited for agent",
  target: {
    address: null,
    sessionId: { kind: "workspace", workspaceSessionId: "5ef8" },
    label: "chat:5ef8",
    title: null,
  },
  query: null,
  taskId: null,
  count: null,
  status: null,
  message: null,
  detail: null,
  isRunning: false,
  ...fields,
});

const failed = {
  code: "failed",
  label: "Failed",
  tone: "destructive",
  description: "The session stopped with an error.",
} as const;

const started = {
  code: "started",
  label: "Started",
  tone: "success",
  description: "The agent started a turn with the message.",
} as const;

const sentMessage = {
  text: "## Check\n\nThat the **login** page builds.",
  isCut: false,
};

describe("agent party title", () => {
  const byId: AgentParty = {
    kind: "session",
    session: { kind: "workspace", workspaceSessionId: "5ef8", workspaceId: "ws" },
    label: "chat:5ef8",
    title: null,
  };

  test("shows the current title, and never the raw ID of a session that a call names", () => {
    expect(agentPartyTitle(byId, { status: "loading" })).toBe("Session");
    const entry: SessionDirectoryEntry = {
      sessionId: "workspace:5ef8",
      link: "openducktor://session/ws/workspace/5ef8",
      address: { kind: "workspace", workspaceSessionId: "5ef8", workspaceId: "ws" },
      workspaceName: "Workspace",
      displayName: "Login decision",
      kind: "workspace",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "opencode",
      externalSessionId: "5ef8",
      workingDirectory: "/repo",
      status: "idle",
      lastActivityAt: "2026-12-06T10:00:00.000Z",
      archived: false,
    };
    expect(agentPartyTitle(byId, { status: "available", entry })).toBe("Login decision");
    expect(agentPartyTitle({ ...byId, title: "Old title" }, { status: "unavailable" })).toBe(
      "Old title",
    );
    expect(agentPartyTitle({ ...byId, session: null }, { status: "unavailable" })).toBe(
      "chat:5ef8",
    );
    expect(agentPartyTitle({ kind: "tools" }, { status: "unavailable" })).toBe("OpenDucktor tools");
  });
});

describe("exchange lines", () => {
  test("previews the first line of a Markdown text without its marks", () => {
    expect(previewLine("\n## **Ready** to `ship`.\nMore")).toBe("Ready to ship.");
    expect(previewLine("- [x] _Done_")).toBe("[x] Done");
  });

  test("reads the running wait, the reply with its time, and a wait without a reply", () => {
    expect(readExchangeReply(line({ isRunning: true }), null)).toEqual({ kind: "waiting" });
    expect(readExchangeReply(line({ message: sentMessage }), 30_000)).toEqual({
      kind: "reply",
      text: sentMessage.text,
      durationMs: 30_000,
    });
    expect(
      readExchangeReply(line({ status: failed, detail: "The runtime stopped." }), 30_000),
    ).toEqual({ kind: "none", status: failed, detail: "The runtime stopped." });
    expect(noReplySummary({ kind: "none", status: failed, detail: "The runtime stopped." })).toBe(
      "Failed · The runtime stopped.",
    );
    expect(noReplySummary({ kind: "none", status: null, detail: null })).toBe("");
  });

  test("says each line as a sentence with the session, the text, the status, and the time", () => {
    expect(
      sentLineLabel({
        title: "Login decision",
        text: sentMessage.text,
        status: started,
        time: "9:40 PM",
      }),
    ).toBe("Message to Login decision, Check, Started, 9:40 PM");
    expect(
      replyLineLabel({
        title: "Login decision",
        reply: { kind: "reply", text: "**Ready**.", durationMs: 30_000 },
        time: "9:41 PM",
      }),
    ).toBe("Login decision replied, Ready., after 30s, 9:41 PM");
    expect(replyLineLabel({ title: "Session", reply: { kind: "waiting" }, time: "9:40 PM" })).toBe(
      "Waiting for Session to reply",
    );
    expect(
      replyLineLabel({
        title: "Session",
        reply: { kind: "none", status: failed, detail: null },
        time: "9:40 PM",
      }),
    ).toBe("Session did not reply, Failed, 9:40 PM");
  });
});
