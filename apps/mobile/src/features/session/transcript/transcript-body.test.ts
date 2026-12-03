import { describe, expect, test } from "bun:test";
import type { AgentChatTranscriptNotice } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { selectTranscriptBody } from "./transcript-body";

const CONTENT = { kind: "content" } as const;
const session = { id: "session" };
const failure: AgentChatTranscriptNotice = {
  kind: "session_failed",
  severity: "error",
  title: "Failed to load session",
  description: "History unavailable",
};

describe("selectTranscriptBody", () => {
  test("shows the wait before the session and its notice", () => {
    expect(
      selectTranscriptBody({
        view: { kind: "skeleton", label: "Loading session" },
        session,
        notice: failure,
        rowCount: 3,
      }),
    ).toEqual({ kind: "skeleton", label: "Loading session" });
  });

  test("shows the notice of a transcript without a session, or else the empty note", () => {
    expect(
      selectTranscriptBody({ view: CONTENT, session: null, notice: failure, rowCount: 0 }),
    ).toEqual({ kind: "notice", notice: failure });
    expect(
      selectTranscriptBody({ view: CONTENT, session: null, notice: null, rowCount: 0 }),
    ).toEqual({ kind: "emptyNote" });
  });

  test("shows a session without messages as empty, and a session with rows as its list", () => {
    expect(selectTranscriptBody({ view: CONTENT, session, notice: null, rowCount: 0 })).toEqual({
      kind: "emptySession",
    });
    expect(selectTranscriptBody({ view: CONTENT, session, notice: null, rowCount: 2 })).toEqual({
      kind: "list",
      session,
    });
  });
});
