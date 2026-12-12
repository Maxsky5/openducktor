import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveSnapshot, RuntimeKind } from "@openducktor/contracts";
import { createRuntimeImpactTracker } from "./runtime-impact-tracker";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const workspaceA = { runnerId: RUNNER_ID, workspaceId: "workspace-a" };
const workspaceB = { runnerId: RUNNER_ID, workspaceId: "workspace-b" };
const otherRunnerWorkspaceA = {
  runnerId: "00000000-0000-4000-8000-000000000002",
  workspaceId: "workspace-a",
};

const snapshot = (
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
  runtimeKind: RuntimeKind = "codex",
): AgentSessionLiveSnapshot => ({
  ref: {
    ...workspaceA,
    runtimeKind,
    workingDirectory: "/repo-a/worktree",
    externalSessionId,
  },
  activity: "running",
  title: `Session ${externalSessionId}`,
  startedAt: "2026-10-03T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});

describe("createRuntimeImpactTracker", () => {
  test("signals a new session and a reviewed field change, but not context progress", () => {
    const track = createRuntimeImpactTracker();

    expect(track({ type: "session_upsert", session: snapshot("session-1") })).toEqual({
      runtimeKinds: ["codex"],
      runtimeProfileIds: ["codex"],
    });
    expect(track({ type: "session_upsert", session: snapshot("session-1") })).toEqual({
      runtimeKinds: [],
      runtimeProfileIds: [],
    });
    expect(
      track({
        type: "session_upsert",
        session: snapshot("session-1", {
          contextUsage: { totalTokens: 10, providerId: "openai", modelId: "gpt" },
        }),
      }),
    ).toEqual({ runtimeKinds: [], runtimeProfileIds: [] });
    expect(
      track({ type: "session_upsert", session: snapshot("session-1", { activity: "idle" }) }),
    ).toEqual({ runtimeKinds: ["codex"], runtimeProfileIds: ["codex"] });
  });

  test("signals a removed session once", () => {
    const track = createRuntimeImpactTracker();
    track({ type: "session_upsert", session: snapshot("session-1") });

    expect(track({ type: "session_removed", ref: snapshot("session-1").ref })).toEqual({
      runtimeKinds: ["codex"],
      runtimeProfileIds: ["codex"],
    });
    expect(track({ type: "session_removed", ref: snapshot("session-1").ref })).toEqual({
      runtimeKinds: [],
      runtimeProfileIds: [],
    });
  });

  test("drops only the unlisted sessions of the snapshot workspace", () => {
    const track = createRuntimeImpactTracker();
    track({ type: "session_upsert", session: snapshot("session-1") });

    expect(track({ type: "snapshot", messageQueues: [], ...workspaceB, sessions: [] })).toEqual({
      runtimeKinds: [],
      runtimeProfileIds: [],
    });
    expect(
      track({ type: "snapshot", messageQueues: [], ...otherRunnerWorkspaceA, sessions: [] }),
    ).toEqual({ runtimeKinds: [], runtimeProfileIds: [] });
    expect(
      track({
        type: "snapshot",
        messageQueues: [],
        ...workspaceA,
        sessions: [snapshot("session-1")],
      }),
    ).toEqual({ runtimeKinds: [], runtimeProfileIds: [] });
    expect(track({ type: "snapshot", messageQueues: [], ...workspaceA, sessions: [] })).toEqual({
      runtimeKinds: ["codex"],
      runtimeProfileIds: ["codex"],
    });
    expect(track({ type: "session_removed", ref: snapshot("session-1").ref })).toEqual({
      runtimeKinds: [],
      runtimeProfileIds: [],
    });
  });

  test("reports each changed runtime kind and profile of a snapshot once", () => {
    const track = createRuntimeImpactTracker();

    expect(
      track({
        type: "snapshot",
        messageQueues: [],
        ...workspaceA,
        sessions: [
          snapshot("session-1", { runtimeProfileId: "codex-work" }),
          snapshot("session-2", { runtimeProfileId: "codex-work" }),
          snapshot("session-3", { runtimeProfileId: "opencode" }, "opencode"),
        ],
      }),
    ).toEqual({
      runtimeKinds: ["codex", "opencode"],
      runtimeProfileIds: ["codex-work", "opencode"],
    });
  });

  test("ignores envelopes that carry no session change", () => {
    const track = createRuntimeImpactTracker();

    expect(track({ type: "fault", ...workspaceA, operation: "test", message: "lost" })).toEqual({
      runtimeKinds: [],
      runtimeProfileIds: [],
    });
  });
});
