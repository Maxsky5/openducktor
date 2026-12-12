import { describe, expect, test } from "bun:test";
import type {
  PublicSessionEntry,
  ReadSessionMessage,
  ReadSessionResult,
} from "@openducktor/contracts";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { readSessionReadPage } from "./session-read-page";

const readCall = (output: ReadSessionResult | Pick<ReadSessionResult, "session">): ToolMeta => ({
  kind: "tool",
  partId: "part-read",
  callId: "call-read",
  tool: "openducktor_odt_read_session",
  toolType: "generic",
  status: "completed",
  input: { session: "chat:c-1" },
  output: JSON.stringify(output),
});

const SESSION: PublicSessionEntry = {
  link: "openducktor://session?workspace=ws-1&kind=workspace&session=c-1",
  title: "Login decision",
  type: "chat",
  runtimeKind: "opencode",
  status: "idle",
  lastActivityAt: "2026-12-10T22:02:23.954Z",
};

const message = (fields: Partial<ReadSessionMessage>): ReadSessionMessage => ({
  sender: { kind: "user" },
  createdAt: "2026-12-10T22:02:21.945Z",
  text: "Hello",
  ...fields,
});

describe("readSessionReadPage", () => {
  test("names the sender of each message, and says what stays to read", () => {
    const page = readSessionReadPage(
      readCall({
        session: SESSION,
        messages: [
          message({}),
          message({
            sender: { kind: "agent" },
            text: "**Done**",
            messageId: "m-2",
            nextTextOffset: 500,
          }),
          message({
            sender: {
              kind: "session",
              title: "Planner",
              link: "openducktor://session?workspace=ws-1&kind=workspace&session=c-2",
            },
          }),
        ],
        beforePosition: 1,
        afterPosition: null,
      }),
    );

    expect(page?.messages.map((item) => item.sender.label)).toEqual(["User", "Agent", "Planner"]);
    expect(page?.messages.map((item) => item.isCut)).toEqual([false, true, false]);
    expect(page?.messages[2]?.sender).toMatchObject({
      kind: "session",
      target: { address: { workspaceId: "ws-1", workspaceSessionId: "c-2" } },
    });
    expect(page?.hasEarlier).toBe(true);
    expect(page?.hasLater).toBe(false);
  });

  test("reads nothing from another tool or an output that is not a page", () => {
    const output = { session: SESSION };
    expect(readSessionReadPage({ ...readCall(output), tool: "bash" })).toBeNull();
    expect(readSessionReadPage(readCall(output))).toBeNull();
  });
});
