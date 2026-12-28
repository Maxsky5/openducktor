import { describe, expect, test } from "bun:test";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createAgentSessionFixture } from "./agent-studio-test-utils";
import {
  toAgentStudioTranscriptSession,
  toAgentStudioTranscriptTarget,
} from "./agent-studio-transcript";

const BUFFERING_MESSAGE =
  "Our systems are thinking a bit more about this request before responding.";

describe("agent studio transcript", () => {
  test("constructs workflow routing in the Agent Studio adapter", () => {
    const identity = toAgentSessionIdentity(
      createAgentSessionFixture({
        externalSessionId: "session-build",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktrees/build",
      }),
    );

    expect(
      toAgentStudioTranscriptTarget({
        identity,
        workspaceId: "workspace-1",
        taskId: "openducktor-1234",
        role: "build",
      }),
    ).toEqual({
      ...identity,
      sessionScope: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "openducktor-1234",
        role: "build",
      },
    });
  });

  test("projects the runtime status from the matching loaded session", () => {
    const session = createAgentSessionFixture({
      externalSessionId: "session-buffering",
      runtimeKind: "codex",
      runtimeStatusMessage: BUFFERING_MESSAGE,
    });

    expect(
      toAgentStudioTranscriptSession({
        identity: toAgentSessionIdentity(session),
        activityState: "running",
        loadedSession: session,
      })?.runtimeStatusMessage,
    ).toBe(BUFFERING_MESSAGE);
  });

  test("tells the transcript that the session has earlier messages", () => {
    const historyPagination = {
      hasEarlier: true,
      nextBeforeMessageId: "message-1",
      loadingEarlier: false,
      earlierError: null,
    };
    const session = createAgentSessionFixture({
      externalSessionId: "session-long",
      runtimeKind: "claude",
      historyPagination,
    });

    expect(
      toAgentStudioTranscriptSession({
        identity: toAgentSessionIdentity(session),
        activityState: "idle",
        loadedSession: session,
      })?.historyPagination,
    ).toEqual(historyPagination);
  });

  test("does not project a thread from a different runtime identity", () => {
    const selectedSession = createAgentSessionFixture({
      externalSessionId: "session-shared",
      runtimeKind: "codex",
      workingDirectory: "/repo/selected-worktree",
    });
    const staleLoadedSession = createAgentSessionFixture({
      externalSessionId: "session-shared",
      runtimeKind: "opencode",
      workingDirectory: "/repo/stale-worktree",
      runtimeStatusMessage: BUFFERING_MESSAGE,
    });

    expect(
      toAgentStudioTranscriptSession({
        identity: toAgentSessionIdentity(selectedSession),
        activityState: "running",
        loadedSession: staleLoadedSession,
      }),
    ).toBeNull();
  });
});
