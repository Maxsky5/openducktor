import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveSnapshot } from "@openducktor/contracts";
import { toAgentSessionIdentity } from "../../../lib/agent-session-identity";
import { createLiveSessionSnapshot } from "../../../test-support/agent-session-live-fixture";
import { createAgentSessionFixture } from "../../../test-support/shared-test-fixtures";
import { createAgentSessionCollection, getAgentSession } from "../../agent-session-collection";
import { applyAgentSessionLiveDelta } from "./agent-session-live-projection";
import { projectSessionTranscriptActivity } from "./agent-session-live-activity";

/** Applies one live snapshot to a session with the given terminal status and episode. */
const applySnapshot = (
  status: "stopped" | "error",
  executionEpisodeId: string,
  overrides: Partial<AgentSessionLiveSnapshot>,
) => {
  const session = createAgentSessionFixture({ status, executionEpisodeId });
  const next = applyAgentSessionLiveDelta({
    current: createAgentSessionCollection([session]),
    envelope: {
      type: "session_upsert",
      session: createLiveSessionSnapshot(
        { ...toAgentSessionIdentity(session), workspaceId: "workspace-1" },
        overrides,
      ),
    },
  });
  return getAgentSession(next, session);
};

describe("ordered session execution episodes", () => {
  test.each(["stopped", "error"] as const)("accepts a new episode after %s", (status) => {
    expect(applySnapshot(status, "old", { executionEpisodeId: "new" })).toMatchObject({
      status: "idle",
      executionEpisodeId: "new",
    });
  });
  test.each(["stopped", "error"] as const)("shows current pending input after %s", (status) => {
    const pending = {
      pendingApprovals: [
        { requestId: "permission", requestType: "command_execution" as const, title: "Run" },
      ],
      pendingQuestions: [{ requestId: "question", questions: [] }],
    };
    expect(
      applySnapshot(status, "same", {
        activity: "waiting_for_permission",
        executionEpisodeId: "same",
        ...pending,
      }),
    ).toMatchObject({ status: "idle", ...pending });
  });
  test("keeps the same state object for stream chunks with no activity change", () => {
    const session = createAgentSessionFixture({ status: "running", runtimeStatusMessage: null });
    expect(
      projectSessionTranscriptActivity(session, {
        type: "assistant_delta",
        channel: "text",
        messageId: "message",
        delta: "next",
        externalSessionId: session.externalSessionId,
        timestamp: "2026-09-12T12:00:00Z",
      }),
    ).toBe(session);
  });
});
