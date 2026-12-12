import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveEnvelope, AgentSessionLiveRef } from "@openducktor/contracts";
import { createUsageLimitStops, USAGE_LIMIT_RESUME_GRACE_MS } from "./usage-limit-stops";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const BASE = Date.parse("2026-11-15T00:00:00.000Z");
const RESET = BASE + 60 * 60_000;
const ref: AgentSessionLiveRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "claude",
  workingDirectory: "/repo/worktree",
  externalSessionId: "session-1",
};
const eventBase = {
  externalSessionId: ref.externalSessionId,
  timestamp: new Date(BASE).toISOString(),
  sessionRef: ref,
};
const limitError = (resetsAtEpochMs: number): AgentSessionLiveEnvelope => ({
  type: "transcript_event",
  event: {
    ...eventBase,
    type: "turn_error",
    messageId: "limit-1",
    message: "Session limit reached.",
    usageLimit: { resetsAtEpochMs },
  },
});
const turnFailed: AgentSessionLiveEnvelope = {
  type: "transcript_event",
  event: {
    ...eventBase,
    type: "session_turn_finished",
    completionId: "result-1",
    messageIds: [],
    turnOutcome: "failed",
  },
};

/** A stop of an enabled tracker that waits for its root check. */
const planningStop = () => {
  const stops = createUsageLimitStops(() => {});
  stops.setEnabled(true);
  stops.observe(limitError(RESET));
  const stop = stops.observe(turnFailed);
  if (!stop) throw new Error("Expected a stop to plan.");
  return { stops, stop };
};

describe("usage-limit stops", () => {
  test("a reset update during the root check is checked when the check returns", () => {
    const { stops, stop } = planningStop();

    expect(stops.observe(limitError(BASE))).toBeNull();
    stops.planned(stop, true);

    expect(stops.entry(ref)).toBeNull();
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS).due).toEqual([]);
  });

  test("the owner's own resume shows work without ending its stop", () => {
    const { stops, stop } = planningStop();
    stops.planned(stop, true);
    stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS);
    expect(
      stops.startResume(stop, {
        kind: "ready",
        now: RESET + 60_000,
        recovery: { kind: "recovered" },
      }),
    ).toBe(true);

    stops.observe({
      type: "session_operation_updated",
      observation: { ref, kind: "continue", pending: true, nativeOutcome: "not_issued" },
    });
    stops.observe({
      type: "session_upsert",
      session: {
        ref,
        activity: "running",
        title: "Build",
        startedAt: new Date(BASE).toISOString(),
        pendingApprovals: [],
        pendingQuestions: [],
        contextUsage: null,
      },
    });

    expect(stops.entry(ref)).toMatchObject({ state: "resuming" });
    expect(stops.cancel(ref, "limit-1")).toBe(false);
  });

  test("clients see a due stop as scheduled, and no stop while the setting is off", () => {
    const { stops, stop } = planningStop();
    stops.planned(stop, true);
    stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS);
    expect(stops.entry(ref)).toMatchObject({ state: "scheduled" });

    stops.setEnabled(false);
    expect(stops.entry(ref)).toBeNull();
    stops.setEnabled(true);
    expect(stops.entry(ref)).toMatchObject({
      state: "scheduled",
      resumeAtEpochMs: RESET + USAGE_LIMIT_RESUME_GRACE_MS,
    });
  });

  const sessionUpsert = (
    activity: "idle" | "running",
    foregroundTurnActive: boolean,
  ): AgentSessionLiveEnvelope => ({
    type: "session_upsert",
    session: {
      ref,
      activity,
      foregroundTurnActive,
      title: "Build",
      startedAt: new Date(BASE).toISOString(),
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    },
  });

  type ToolPart = Extract<
    Extract<
      Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }>["event"],
      { type: "assistant_part" }
    >["part"],
    { kind: "tool" }
  >;

  const toolPartEvent = (overrides: Partial<ToolPart>): AgentSessionLiveEnvelope => ({
    type: "transcript_event",
    event: {
      ...eventBase,
      type: "assistant_part",
      part: {
        kind: "tool",
        messageId: "turn-1",
        partId: "tool-1",
        tool: "Bash",
        toolType: "bash",
        callId: "call-1",
        status: "running",
        ...overrides,
      },
    },
  });

  test("ignores a Claude foreground-active pulse and background part updates until real turn work arrives", () => {
    const { stops, stop } = planningStop();
    stops.planned(stop, true);

    stops.observe(sessionUpsert("running", true));
    stops.observe({
      type: "transcript_event",
      event: {
        ...eventBase,
        type: "assistant_part",
        part: {
          kind: "subagent",
          messageId: "bg-1",
          partId: "sub-1",
          correlationKey: "call-bg-1",
          status: "completed",
        },
      },
    });
    stops.observe(
      toolPartEvent({
        messageId: "bg-2",
        partId: "tool-bg-1",
        callId: "call-bash-1",
        status: "completed",
      }),
    );
    stops.observe({
      type: "transcript_event",
      event: {
        ...eventBase,
        type: "session_turn_finished",
        completionId: "notif-result-1",
        messageIds: [],
        turnOutcome: "completed",
      },
    });
    stops.observe({
      type: "transcript_event",
      event: {
        ...eventBase,
        type: "session_idle",
        turnOutcome: "completed",
      },
    });

    expect(stops.entry(ref)).toMatchObject({
      state: "scheduled",
      resumeAtEpochMs: RESET + USAGE_LIMIT_RESUME_GRACE_MS,
    });

    stops.observe(
      toolPartEvent({
        messageId: "wake-reply-1",
        partId: "tool-new-1",
        tool: "Read",
        toolType: "read",
        callId: "call-read-1",
        status: "running",
      }),
    );

    expect(stops.entry(ref)).toBeNull();
  });

  test("defers a scheduled stop while foreground work is active and wakes it when idle", () => {
    const changes: AgentSessionLiveRef[] = [];
    const stops = createUsageLimitStops((changedRef) => changes.push(changedRef));
    stops.setEnabled(true);
    stops.observe(limitError(RESET));
    const stop = stops.observe(turnFailed);
    if (!stop) throw new Error("Expected a stop to plan.");
    stops.planned(stop, true);
    stops.observe(sessionUpsert("running", true));

    // Active sessions are gated directly in takeDue without starting due-time checks.
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS).due).toEqual([]);
    expect(stops.entry(ref)).toMatchObject({
      state: "scheduled",
      resumeAtEpochMs: RESET + USAGE_LIMIT_RESUME_GRACE_MS,
    });

    changes.length = 0;
    stops.observe(sessionUpsert("idle", false));
    expect(changes).toEqual([ref]);

    const due = stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS + 1_000).due;
    expect(due).toEqual([stop]);
    expect(
      stops.startResume(stop, {
        kind: "ready",
        now: RESET + USAGE_LIMIT_RESUME_GRACE_MS + 1_000,
        recovery: { kind: "recovered" },
      }),
    ).toBe(true);
  });

  test("defers when due-time live read finds an active turn, or retries immediately if idle arrived meanwhile", () => {
    const { stops, stop } = planningStop();
    stops.planned(stop, true);
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS).due).toEqual([stop]);

    // Live read discovered an active turn before an upsert arrived.
    expect(stops.startResume(stop, { kind: "active_turn" })).toBe(false);
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS + 1_000).due).toEqual([]);

    stops.observe(sessionUpsert("idle", false));
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS + 1_000).due).toEqual([stop]);

    // Wake finishes before startResume reports active_turn.
    stops.observe(sessionUpsert("idle", false));
    expect(stops.startResume(stop, { kind: "active_turn" })).toBe(false);
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS + 1_000).due).toEqual([stop]);
  });

  test("clears stale active foreground entries when a repo snapshot omits the session", () => {
    const otherRef: AgentSessionLiveRef = { ...ref, workspaceId: "other-workspace" };
    const changes: AgentSessionLiveRef[] = [];
    const stops = createUsageLimitStops((changedRef) => changes.push(changedRef));
    stops.setEnabled(true);
    stops.observe(limitError(RESET));
    const stop = stops.observe(turnFailed);
    if (!stop) throw new Error("Expected a stop to plan.");
    stops.planned(stop, true);
    stops.observe(sessionUpsert("running", true));
    stops.observe({
      type: "session_upsert",
      session: {
        ref: otherRef,
        activity: "running",
        foregroundTurnActive: true,
        title: "Other",
        startedAt: new Date(BASE).toISOString(),
        pendingApprovals: [],
        pendingQuestions: [],
        contextUsage: null,
      },
    });

    // An authoritative empty snapshot of the workspace clears its active session and wakes its stop.
    changes.length = 0;
    stops.observe({
      type: "snapshot",
      runnerId: ref.runnerId,
      workspaceId: ref.workspaceId,
      sessions: [],
      messageQueues: [],
    });
    expect(changes).toEqual([ref]);
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS).due).toEqual([stop]);

    // Unrelated repo sessions stay active after /repo's snapshot.
    const otherLimit: AgentSessionLiveEnvelope = {
      type: "transcript_event",
      event: {
        externalSessionId: otherRef.externalSessionId,
        timestamp: new Date(BASE).toISOString(),
        sessionRef: otherRef,
        type: "turn_error",
        messageId: "other-limit-1",
        message: "Limit reached.",
        usageLimit: { resetsAtEpochMs: RESET },
      },
    };
    const otherTurnFailed: AgentSessionLiveEnvelope = {
      type: "transcript_event",
      event: {
        externalSessionId: otherRef.externalSessionId,
        timestamp: new Date(BASE).toISOString(),
        sessionRef: otherRef,
        type: "session_turn_finished",
        completionId: "other-result-1",
        messageIds: [],
        turnOutcome: "failed",
      },
    };
    stops.observe(otherLimit);
    const otherStop = stops.observe(otherTurnFailed);
    if (!otherStop) throw new Error("Expected other stop to plan.");
    stops.planned(otherStop, true);
    expect(stops.takeDue(RESET + USAGE_LIMIT_RESUME_GRACE_MS).due).toEqual([]);
  });

  test("invalidates an in-flight history restore when a newer live usage-limit stop arrives and is cancelled", () => {
    const found = {
      stopId: "limit-disk-1",
      occurredAtEpochMs: BASE - 60_000,
      resetsAtEpochMs: RESET,
    };
    const stops = createUsageLimitStops(() => {});
    stops.setEnabled(true);
    const pending = stops.beginRestore(ref);

    stops.observe({
      type: "transcript_event",
      event: {
        ...eventBase,
        type: "turn_error",
        messageId: "limit-live-2",
        message: "Limit reached.",
        usageLimit: { resetsAtEpochMs: RESET + 60_000 },
      },
    });
    expect(stops.cancel(ref, "limit-live-2")).toBe(true);

    expect(pending.restore(found, BASE)).toBeNull();
    expect(stops.entry(ref)).toBeNull();
  });

  test("cancels a scheduled Codex stop on non-limit session_error", () => {
    const codexRef: AgentSessionLiveRef = { ...ref, runtimeKind: "codex" };
    const codexBase = {
      externalSessionId: codexRef.externalSessionId,
      timestamp: new Date(BASE).toISOString(),
      sessionRef: codexRef,
    };
    const stops = createUsageLimitStops(() => {});
    stops.setEnabled(true);
    stops.observe({
      type: "transcript_event",
      event: {
        ...codexBase,
        type: "turn_error",
        messageId: "codex-limit-1",
        message: "Usage limit reached.",
        usageLimit: { resetsAtEpochMs: RESET },
      },
    });
    const stop = stops.observe({
      type: "transcript_event",
      event: {
        ...codexBase,
        type: "session_idle",
        turnOutcome: "failed",
      },
    });
    if (!stop) throw new Error("Expected Codex stop to plan.");
    stops.planned(stop, true);
    expect(stops.entry(codexRef)).toMatchObject({ state: "scheduled" });

    stops.observe({
      type: "transcript_event",
      event: {
        ...codexBase,
        type: "session_error",
        message: "Codex turn failed.",
      },
    });
    expect(stops.entry(codexRef)).toBeNull();
  });

  test("ignores running progress for background or tool_progress updates while cancelling on new tool calls", () => {
    const { stops, stop } = planningStop();
    stops.planned(stop, true);

    // Elapsed tool_progress heartbeat without background metadata.
    stops.observe(
      toolPartEvent({
        partId: "call-existing-1",
        callId: "call-existing-1",
        metadata: { elapsedTimeSeconds: 12, durationMs: 12_000 },
      }),
    );
    // Background task progress update.
    stops.observe(
      toolPartEvent({
        messageId: "turn-0",
        partId: "call-restored-bg",
        callId: "call-restored-bg",
        metadata: { backgroundTaskId: "task-bg-1", backgroundTaskStatus: "running" },
      }),
    );
    expect(stops.entry(ref)).toMatchObject({
      state: "scheduled",
      resumeAtEpochMs: RESET + USAGE_LIMIT_RESUME_GRACE_MS,
    });

    // A genuinely new tool call cancels the scheduled stop.
    stops.observe(
      toolPartEvent({
        messageId: "turn-2",
        partId: "call-new-2",
        tool: "Read",
        toolType: "read",
        callId: "call-new-2",
      }),
    );
    expect(stops.entry(ref)).toBeNull();
  });

  test("preserves pending restore invalidation across session_removed after Stop or new work", () => {
    const found = {
      stopId: "limit-1",
      occurredAtEpochMs: BASE - 60_000,
      resetsAtEpochMs: RESET,
    };
    const invalidations: AgentSessionLiveEnvelope[] = [
      {
        type: "session_operation_updated",
        observation: { ref, kind: "stop", pending: true, nativeOutcome: "not_issued" },
      },
      {
        type: "transcript_event",
        event: {
          ...eventBase,
          type: "user_message",
          messageId: "user-2",
          message: "Continue",
          parts: [],
          state: "read",
        },
      },
    ];

    for (const invalidation of invalidations) {
      const stops = createUsageLimitStops(() => {});
      stops.setEnabled(true);
      const pending = stops.beginRestore(ref);
      stops.observe(invalidation);
      stops.observe({ type: "session_removed", ref });

      expect(pending.restore(found, BASE)).toBeNull();
      expect(stops.entry(ref)).toBeNull();
    }

    // Without invalidating work, session removal does not block a legitimate restore.
    const stops = createUsageLimitStops(() => {});
    stops.setEnabled(true);
    const pending = stops.beginRestore(ref);
    stops.observe({ type: "session_removed", ref });
    const restored = pending.restore(found, BASE);
    expect(restored).not.toBeNull();
    // A pending restore handle is single-use.
    expect(pending.restore(found, BASE)).toBeNull();

    // Releasing a pending restore handle prevents a later restore call from applying.
    const releasedStops = createUsageLimitStops(() => {});
    releasedStops.setEnabled(true);
    const releasedPending = releasedStops.beginRestore(ref);
    releasedPending.release();
    expect(releasedPending.restore(found, BASE)).toBeNull();
  });

  test("ends a scheduled Claude stop on assistant output or a non-limit turn error", () => {
    const cases: AgentSessionLiveEnvelope[] = [
      {
        type: "transcript_event",
        event: {
          ...eventBase,
          type: "assistant_delta",
          channel: "text",
          messageId: "wake-1",
          delta: "Checking background output.",
        },
      },
      {
        type: "transcript_event",
        event: {
          ...eventBase,
          type: "assistant_message",
          messageId: "wake-2",
          message: "Done.",
        },
      },
      {
        type: "transcript_event",
        event: {
          ...eventBase,
          type: "turn_error",
          messageId: "wake-err-1",
          message: "Unexpected runtime error.",
        },
      },
    ];

    for (const envelope of cases) {
      const { stops, stop } = planningStop();
      stops.planned(stop, true);
      stops.observe(envelope);
      expect(stops.entry(ref)).toBeNull();
    }
  });
});
