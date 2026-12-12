import { describe, expect, test } from "bun:test";
import {
  agentSessionContextUsageSchema,
  agentSessionLiveEnvelopeSchema,
  agentSessionLiveLoadContextInputSchema,
  agentSessionLiveReadResultSchema,
  agentSessionLiveRefreshInputSchema,
  agentSessionLiveReplyApprovalInputSchema,
  agentSessionLiveSnapshotSchema,
} from "./agent-session-live-schemas";
import type { AgentSessionLiveRef } from "./agent-session-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const ref = {
  runnerId: RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex",
  workingDirectory: "/repo/worktree",
  externalSessionId: "thread-1",
} as const satisfies AgentSessionLiveRef;

const snapshot = {
  ref,
  activity: "waiting_for_permission",
  title: "Implement live state",
  startedAt: "2026-07-16T10:00:00.000Z",
  pendingApprovals: [
    {
      requestId: "opaque-request-1",
      requestType: "command_execution",
      title: "Run tests",
      command: { command: "bun test", workingDirectory: "/repo/worktree" },
      supportedReplyOutcomes: ["approve_once", "reject"],
    },
  ],
  pendingQuestions: [],
  contextUsage: null,
} as const;

describe("agent-session live contracts", () => {
  test("parses snapshots with explicit unknown or populated context usage", () => {
    expect(agentSessionLiveSnapshotSchema.parse(snapshot)).toEqual(snapshot);

    const populated = {
      ...snapshot,
      contextUsage: {
        totalTokens: 12_000,
        contextWindow: 200_000,
        outputLimit: 32_000,
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "build",
      },
    };
    expect(agentSessionLiveSnapshotSchema.parse(populated)).toEqual(populated);
    const backgroundOnly = { ...snapshot, activity: "running", foregroundTurnActive: false };
    expect(agentSessionLiveSnapshotSchema.parse(backgroundOnly)).toEqual(backgroundOnly);
  });

  test("keeps the reason of a failed status read on a snapshot", () => {
    const stale = { ...snapshot, statusUnavailableReason: "Session status read failed." };

    expect(agentSessionLiveSnapshotSchema.parse(stale)).toEqual(stale);
    expect(
      agentSessionLiveSnapshotSchema.safeParse({ ...snapshot, statusUnavailableReason: "" })
        .success,
    ).toBe(false);
  });

  test("requires finite nonnegative context numbers and ISO timestamps", () => {
    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(agentSessionContextUsageSchema.safeParse({ totalTokens: invalid }).success).toBe(
        false,
      );
    }

    expect(
      agentSessionLiveSnapshotSchema.safeParse({ ...snapshot, startedAt: "last Tuesday" }).success,
    ).toBe(false);
  });

  test("keeps missing point reads distinct from idle live sessions", () => {
    expect(
      agentSessionLiveReadResultSchema.parse({
        type: "live",
        session: { ...snapshot, activity: "idle" },
      }),
    ).toEqual({ type: "live", session: { ...snapshot, activity: "idle" } });
    expect(agentSessionLiveReadResultSchema.parse({ type: "missing", ref })).toEqual({
      type: "missing",
      ref,
    });
    expect(
      agentSessionLiveReadResultSchema.safeParse({
        type: "missing",
        ref,
        activity: "idle",
      }).success,
    ).toBe(false);
  });

  test("accepts only the runner workspace for live refresh", () => {
    expect(
      agentSessionLiveRefreshInputSchema.parse({ runnerId: RUNNER_ID, workspaceId: "repo" }),
    ).toEqual({
      runnerId: RUNNER_ID,
      workspaceId: "repo",
    });
    expect(
      agentSessionLiveRefreshInputSchema.safeParse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        registeredSessionRefs: [ref],
      }).success,
    ).toBe(false);
    expect(
      agentSessionLiveRefreshInputSchema.safeParse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeId: "runtime-private",
      }).success,
    ).toBe(false);
    expect(
      agentSessionLiveSnapshotSchema.safeParse({
        ...snapshot,
        pendingApprovals: [
          {
            ...snapshot.pendingApprovals[0],
            requestInstanceId: "codex-native-id",
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      agentSessionLiveReplyApprovalInputSchema.safeParse({
        ...ref,
        requestId: { runtimeId: "runtime-private", nativeRequestId: 7 },
        outcome: "approve_once",
      }).success,
    ).toBe(false);
  });

  test("accepts an optional startable scope for context loading", () => {
    expect(
      agentSessionLiveLoadContextInputSchema.parse({
        ...ref,
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      }),
    ).toEqual({
      ...ref,
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    });
    expect(agentSessionLiveLoadContextInputSchema.parse(ref)).toEqual(ref);
    expect(
      agentSessionLiveLoadContextInputSchema.parse({
        ...ref,
        sessionScope: { kind: "repository", workspaceId: "repo" },
      }),
    ).toEqual({
      ...ref,
      sessionScope: { kind: "repository", workspaceId: "repo" },
    });

    for (const nativeField of [
      { runtimeId: "runtime-private" },
      { runtimePolicy: { kind: "codex" } },
      { sessionScope: { kind: "unbound" } },
      {
        sessionScope: {
          kind: "workflow",
          workspaceId: "repo",
          taskId: "task-1",
          role: "build",
          runtimeId: "x",
        },
      },
    ]) {
      expect(
        agentSessionLiveLoadContextInputSchema.safeParse({ ...ref, ...nativeField }).success,
      ).toBe(false);
    }
  });

  test("keeps task ownership out of runtime snapshots", () => {
    expect(agentSessionLiveSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(
      agentSessionLiveSnapshotSchema.safeParse({
        ...snapshot,
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "repo",
          taskId: "task-1",
          role: "build",
        },
      }).success,
    ).toBe(false);
  });

  test("routes ordered envelope variants by runner workspace without attachment identity", () => {
    const variants = [
      {
        type: "task_session_records_updated",
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        taskId: "task-1",
        agentSessions: [],
        liveSession: snapshot,
        sequence: 3,
      },
      {
        type: "snapshot",
        messageQueues: [],
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        sessions: [snapshot],
        sequence: 0,
      },
      {
        type: "snapshot",
        messageQueues: [],
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        sessions: [],
        usageLimitAutoResumes: [
          { ref, stopId: "msg-limit", resumeAtEpochMs: 1_800_000_000_000, state: "scheduled" },
        ],
        sequence: 4,
      },
      {
        type: "usage_limit_auto_resume_updated",
        ref,
        autoResume: {
          ref,
          stopId: "msg-limit",
          resumeAtEpochMs: 1_800_000_000_000,
          state: "failed",
          failure: {
            stage: "continue",
            code: "runtime_unavailable",
            message: "The runtime is not available.",
            nextAction: "Start the runtime, then select Resume.",
          },
        },
        sequence: 5,
      },
      { type: "usage_limit_auto_resume_updated", ref, autoResume: null, sequence: 6 },
      { type: "session_upsert", session: snapshot, sequence: 1 },
      { type: "session_removed", ref, sequence: 2 },
      {
        type: "transcript_event",
        event: {
          type: "assistant_delta",
          externalSessionId: ref.externalSessionId,
          timestamp: "2026-07-16T10:00:01.000Z",
          sessionRef: ref,
          channel: "text",
          delta: "hello",
        },
      },
      {
        type: "catalog_invalidated",
        scope: {
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          runtimeKind: ref.runtimeKind,
          workingDirectory: ref.workingDirectory,
        },
      },
      {
        type: "slash_command_catalog_updated",
        scope: {
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          runtimeKind: "claude",
          workingDirectory: ref.workingDirectory,
        },
        catalog: {
          commands: [
            {
              id: "review",
              trigger: "review",
              title: "review",
              source: "command",
              hints: [],
            },
          ],
        },
      },
      {
        type: "fault",
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        message: "Runtime disconnected",
        operation: "agentSessionLive.observe",
        ref,
      },
      {
        type: "fault",
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        message: "Session status read failed",
        operation: "opencode-live-session.refresh-session",
        ref,
        statusUnavailable: true,
      },
    ] as const;

    for (const variant of variants) {
      expect(agentSessionLiveEnvelopeSchema.parse(variant)).toEqual(variant);
      expect(
        agentSessionLiveEnvelopeSchema.safeParse({
          ...variant,
          attachmentId: "obsolete-attachment",
        }).success,
      ).toBe(false);
    }
    expect(
      agentSessionLiveEnvelopeSchema.safeParse({
        type: "fault",
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        message: "Session status read failed",
        statusUnavailable: false,
      }).success,
    ).toBe(false);
  });
});
