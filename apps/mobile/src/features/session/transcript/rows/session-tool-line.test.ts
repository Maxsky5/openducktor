import { describe, expect, test } from "bun:test";
import type { SessionToolLine } from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { sessionToolSummaryText } from "./session-tool-line";

const line = (fields: Partial<SessionToolLine>): SessionToolLine => ({
  kind: "read",
  name: "Read session",
  target: null,
  query: null,
  taskId: null,
  count: null,
  status: null,
  message: null,
  detail: null,
  isRunning: false,
  ...fields,
});

describe("sessionToolSummaryText", () => {
  test("says the session, the search text, the task, the count, and the status of a call", () => {
    expect(
      sessionToolSummaryText(
        line({
          target: { address: null, sessionId: null, label: "Login decision", title: null },
          count: "12 messages",
        }),
      ),
    ).toBe("Login decision, 12 messages");
    expect(sessionToolSummaryText(line({ kind: "list", query: "login", taskId: "TASK-1" }))).toBe(
      "login, TASK-1",
    );
    expect(
      sessionToolSummaryText(
        line({
          kind: "send",
          name: "Message to agent",
          target: { address: null, sessionId: null, label: "Build", title: null },
          status: {
            code: "queued",
            label: "Queued",
            tone: "pending",
            description: "Waits for the turn.",
          },
        }),
      ),
    ).toBe("Build, Queued");
  });
});
