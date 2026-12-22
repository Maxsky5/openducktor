import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { claudeDeniedActionConsent } from "../claude/claude-agent-sdk-tool-denials";
import { describe, expect, test } from "bun:test";
import { agentSessionRefKey, type AgentEvent, type AgentSessionSummary } from "@openducktor/core";
import { createSessionConditions } from "../../application/agent-sessions/agent-message-session-conditions";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import { AsyncInputQueue } from "../claude/claude-agent-sdk-queue";
import { handleClaudeSdkMessage } from "../claude/claude-agent-sdk-events";
import { emptyClaudeQuery } from "../claude/claude-agent-sdk-session-io.test-support";
import { claudeSdkMessageFixture } from "../claude/claude-agent-sdk-test-messages";
import type {
  ClaudeNativeGoal,
  ClaudeSession,
  ClaudeSessionContext,
} from "../claude/claude-agent-sdk-types";
import { createClaudeLiveSessionState } from "./claude-live-session-state";

const claudeRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "claude",
} as const;
const claudeOtherRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "other-repo",
  runtimeKind: "claude",
} as const;

const summary = {
  externalSessionId: "session-1",
  runtimeKind: "claude",
  workingDirectory: "/repo/worktree",
  title: "Claude build",
  sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
  startedAt: "2026-07-17T10:01:00.000Z",
  status: "idle",
} as const satisfies AgentSessionSummary;

const session: ClaudeSessionContext = {
  acceptedUserMessages: [],
  transcriptEnvironment: {},
  checkoutPath: "/repo",
  activeSdkUserTurnCount: 0,
  abortController: new AbortController(),
  activity: "idle",
  externalSessionId: "session-1",
  input: {
    ...claudeRepoScope,
    workingDirectory: "/repo/worktree",
    runtimePolicy: { kind: "claude" },
    sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    systemPrompt: "Build",
  },
  model: undefined,
  pendingApprovals: new Map(),
  pendingQuestions: new Map(),
  pendingUserMessageAdmissions: new Map(),
  unreadSteeredUserMessages: new Map(),
  toolDenialsByCallId: new Map(),
  pendingUserTurnCount: 0,
  queue: new AsyncInputQueue(),
  runtimeId: "runtime-1",
  startedAt: summary.startedAt,
  summary,
  streamAssistantMessageOrdinal: 0,
  streamAssistantMessageIdsByBlockIndex: new Map(),
  subagentMessageIdsByTaskId: new Map(),
  subagentTaskIdsByToolUseId: new Map(),
  toolEndedAtMsByCallId: new Map(),
  toolInputsByCallId: new Map(),
  toolMessageIdsByCallId: new Map(),
  toolNamesByCallId: new Map(),
  toolStartedAtMsByCallId: new Map(),
  todosById: new Map(),
};

const ref = {
  ...claudeRepoScope,
  workingDirectory: "/repo/worktree",
  externalSessionId: "session-1",
};

describe("Claude host live-session state", () => {
  test("projects the native goal from the session activity", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const timestamp = "2026-11-07T10:00:00.000Z";
    const goal = (value: ClaudeNativeGoal | null) =>
      state.applyEvent(session, {
        type: "session_goal_updated",
        externalSessionId: ref.externalSessionId,
        timestamp,
        goal: value,
      });
    goal({ objective: "Ship it" });
    expect(state.listSnapshots()[0]?.goal).toEqual({
      objective: "Ship it",
      status: "waiting_for_message",
    });
    state.applyEvent(session, {
      type: "session_status",
      externalSessionId: ref.externalSessionId,
      timestamp,
      status: { type: "busy", message: null },
    });
    expect(state.listSnapshots()[0]?.goal).toEqual({ objective: "Ship it", status: "active" });
    // A control summary rebuilds the snapshot and keeps the goal.
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary, {
      keepActivity: true,
    });
    expect(state.listSnapshots()[0]?.goal?.status).toBe("active");
    goal({ objective: "Ship it", end: "stopped" });
    expect(state.listSnapshots()[0]?.goal).toEqual({ objective: "Ship it", status: "ended" });
    goal(null);
    expect(state.listSnapshots()[0]?.goal).toBeUndefined();
  });

  test("maps a prompt suggestion to a composer prediction of the root session", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const suggestion = {
      type: "session_prompt_suggestion",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-12-20T10:00:00.000Z",
      suggestion: "Run the tests",
    } as const;

    expect(state.applyEvent(session, suggestion)).toEqual([
      { type: "composer_prediction", ref, text: "Run the tests" },
    ]);
    // A released session takes no late suggestion.
    state.removeSession(ref);
    expect(state.applyEvent(session, suggestion)).toEqual([]);
  });

  describe("background tasks", () => {
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const childRef = { ...ref, externalSessionId: childExternalSessionId };
    const command = {
      taskId: "dev",
      kind: "command",
      title: "bun run dev",
      stop: { allowed: true },
    } as const;
    const subagent = {
      taskId: "child-1",
      kind: "subagent",
      title: "code-reviewer",
      stop: { allowed: true },
    } as const;
    const setup = () => {
      const state = createClaudeLiveSessionState();
      state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
      state.applyEvent(session, {
        type: "assistant_part",
        externalSessionId: ref.externalSessionId,
        timestamp: "2026-11-21T10:00:00.000Z",
        part: {
          kind: "subagent",
          messageId: "root-assistant",
          partId: "claude-subagent:child-1",
          correlationKey: "child-1",
          status: "running",
          externalSessionId: childExternalSessionId,
        },
      });
      const report = (
        sessions: Extract<
          Parameters<typeof state.applyEvent>[1],
          { type: "session_background_tasks_updated" }
        >["sessions"],
      ) =>
        state.applyEvent(session, {
          type: "session_background_tasks_updated",
          externalSessionId: ref.externalSessionId,
          timestamp: "2026-11-21T10:00:01.000Z",
          sessions,
        });
      const read = (target: typeof ref) => {
        const snapshot = state.readSnapshot(target);
        return snapshot.type === "live" ? snapshot.session : undefined;
      };
      return { state, report, read };
    };

    test("projects the reported tasks and the pending result on each session", () => {
      const { report, read } = setup();
      report([
        {
          externalSessionId: ref.externalSessionId,
          tasks: [subagent, command],
          resultPending: true,
        },
        { externalSessionId: childExternalSessionId, tasks: [command], resultPending: false },
      ]);
      expect(read(ref)).toMatchObject({
        backgroundTasks: [subagent, command],
        backgroundResultPending: true,
      });
      expect(read(childRef)?.backgroundTasks).toEqual([command]);
      expect(read(childRef)?.backgroundResultPending).toBeUndefined();

      report([
        { externalSessionId: ref.externalSessionId, tasks: [subagent], resultPending: false },
      ]);
      expect(read(ref)?.backgroundTasks).toEqual([subagent]);
      expect(read(ref)?.backgroundResultPending).toBeUndefined();
      expect(read(childRef)?.backgroundTasks).toBeUndefined();
    });

    test("keeps a subagent with a running task in Background after its part ends", () => {
      const { state, report, read } = setup();
      report([
        { externalSessionId: ref.externalSessionId, tasks: [command], resultPending: false },
        { externalSessionId: childExternalSessionId, tasks: [command], resultPending: false },
      ]);
      state.applyEvent(session, {
        type: "assistant_part",
        externalSessionId: ref.externalSessionId,
        timestamp: "2026-11-21T10:00:02.000Z",
        part: {
          kind: "subagent",
          messageId: "root-assistant",
          partId: "claude-subagent:child-1",
          correlationKey: "child-1",
          status: "completed",
          externalSessionId: childExternalSessionId,
        },
      });
      expect(read(childRef)).toMatchObject({
        activity: "running",
        foregroundTurnActive: false,
        backgroundTasks: [command],
      });

      report([]);
      expect(read(childRef)?.activity).toBe("idle");
      expect(read(childRef)?.foregroundTurnActive).toBeUndefined();
    });

    test("drops the tasks of the root with its idle state", () => {
      const { state, report, read } = setup();
      report([
        { externalSessionId: ref.externalSessionId, tasks: [command], resultPending: false },
      ]);
      const changes = state.applyEvent(session, {
        type: "session_idle",
        externalSessionId: ref.externalSessionId,
        timestamp: "2026-11-21T10:00:02.000Z",
      });
      expect(changes).toContainEqual({
        type: "session_upsert",
        snapshot: expect.not.objectContaining({ backgroundTasks: expect.anything() }),
      });
      expect(read(ref)).toMatchObject({ activity: "idle" });
      expect(read(ref)?.backgroundTasks).toBeUndefined();
    });

    test("clears the tasks when the session tree becomes unavailable or leaves", () => {
      const { state, report, read } = setup();
      const tree = [
        { externalSessionId: ref.externalSessionId, tasks: [command], resultPending: true },
        { externalSessionId: childExternalSessionId, tasks: [command], resultPending: false },
      ];
      report(tree);
      state.applyEvent(session, {
        type: "session_context_error",
        externalSessionId: ref.externalSessionId,
        timestamp: "2026-11-21T10:00:02.000Z",
        message: "Claude stopped.",
        statusUnavailable: true,
      });
      for (const target of [ref, childRef]) {
        expect(read(target)?.backgroundTasks).toBeUndefined();
        expect(read(target)?.backgroundResultPending).toBeUndefined();
      }

      report(tree);
      state.removeSession(ref);
      state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
      expect(read(ref)?.backgroundTasks).toBeUndefined();
    });
  });

  test("keeps a restored goal that arrives before the resume summary", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    state.removeSession(ref);
    state.applyEvent(session, {
      type: "session_goal_updated",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-11-07T10:00:00.000Z",
      goal: { objective: "Ship it" },
    });
    expect(state.listSnapshots()).toEqual([]);
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    expect(state.listSnapshots()[0]?.goal).toEqual({
      objective: "Ship it",
      status: "waiting_for_message",
    });
  });

  test("retains permission notices across control summaries until retraction or removal", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const notice = {
      type: "session_policy_notice" as const,
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-10-03T10:00:00Z",
      messageId: "claude-permission-mode:session-1",
      message: "Claude requested auto mode, but reports default mode.",
    };
    state.applyEvent(session, notice);
    expect(state.listSnapshots()).toMatchObject([
      { policyNotice: { message: notice.message, messageId: notice.messageId } },
    ]);
    const applied = {
      ...notice,
      message: "Claude requested auto mode, but reports acceptEdits mode.",
    };
    state.applyEvent(session, applied);
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: {
        policyNotice: {
          message: applied.message,
          messageId: applied.messageId,
          timestamp: applied.timestamp,
        },
      },
    });
    state.applyEvent(session, {
      type: "transcript_retracted",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-10-03T10:00:01Z",
      messageIds: ["unrelated-message"],
    });
    expect(state.listSnapshots()[0]).toHaveProperty("policyNotice");
    const retraction = {
      type: "transcript_retracted" as const,
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-10-03T10:00:02Z",
      messageIds: [notice.messageId],
    };
    const changes = state.applyEvent(session, retraction);
    expect(changes).toMatchObject([
      { type: "session_upsert", snapshot: { ref } },
      { type: "transcript_event", event: retraction },
    ]);
    expect(changes[0]).not.toHaveProperty("snapshot.policyNotice");
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    expect(state.listSnapshots()[0]).not.toHaveProperty("policyNotice");
    state.applyEvent(session, notice);
    state.removeSession(ref);
    expect(state.applyEvent(session, notice)).toEqual([]);
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    expect(state.listSnapshots()[0]).not.toHaveProperty("policyNotice");
  });

  test("keeps a resumed wake-up turn running in the live snapshot until its result", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const wakeSession: ClaudeSession = {
      ...session,
      activeSdkUserTurnCount: 0,
      activity: "idle",
      pendingApprovals: new Map(),
      pendingQuestions: new Map(),
      query: emptyClaudeQuery(),
      sdkState: "idle",
      toolInputsByCallId: new Map(),
      toolMessageIdsByCallId: new Map(),
      toolNamesByCallId: new Map(),
      toolStartedAtMsByCallId: new Map(),
    };
    const commonInput = {
      session: wakeSession,
      timestamp: "2026-07-17T10:03:00.000Z",
      modelSelection: (model: string) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude" as const,
      }),
      emit: (event: AgentEvent) => {
        state.applyEvent(wakeSession, event);
      },
    };
    const send = (message: Parameters<typeof handleClaudeSdkMessage>[0]["message"]) =>
      handleClaudeSdkMessage({ ...commonInput, message });

    send(
      claudeSdkMessageFixture({
        type: "user",
        parent_tool_use_id: null,
        origin: { kind: "auto-continuation" },
        message: { role: "user", content: "Continue the check" },
      }),
    );
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "running" },
    });

    send(
      claudeSdkMessageFixture({
        type: "stream_event",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Checking files" },
        },
      }),
    );
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "running" },
    });

    send(
      claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Checks complete",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 1, output_tokens: 1 },
        origin: { kind: "auto-continuation" },
      }),
    );
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
  });

  test("blocks parent delivery on child input and restores its latest native activity", () => {
    const state = createClaudeLiveSessionState();
    const conditions = createSessionConditions();
    const publish = (changes: AgentSessionLiveAdapterChange[]) => {
      for (const change of changes) {
        if (change.type === "session_upsert") {
          conditions.observe({ type: "session_upsert", session: change.snapshot });
        }
      }
    };
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const childRef = { ...ref, externalSessionId: childExternalSessionId };
    const status = {
      type: "session_status" as const,
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:01:59.000Z",
      status: { type: "busy" as const, message: null },
      foregroundTurnActive: false,
    };
    publish(state.applyEvent(session, status));
    expect(conditions.canDeliver(agentSessionRefKey(ref))).toBe(true);

    publish(
      state.applyEvent(session, {
        type: "approval_required",
        externalSessionId: childExternalSessionId,
        timestamp: "2026-07-17T10:02:00.000Z",
        requestId: "opaque-1",
        requestType: "command_execution",
        title: "Approve Bash",
        parentExternalSessionId: "session-1",
        childExternalSessionId,
        subagentCorrelationKey: "child-1",
      }),
    );

    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: {
        activity: "waiting_for_permission",
        foregroundTurnActive: false,
        pendingApprovals: [],
      },
    });
    expect(state.readSnapshot({ ...ref, externalSessionId: childExternalSessionId })).toMatchObject(
      {
        type: "live",
        session: {
          activity: "waiting_for_permission",
          parentExternalSessionId: "session-1",
          pendingApprovals: [{ requestId: "opaque-1" }],
        },
      },
    );
    expect(conditions.canDeliver(agentSessionRefKey(ref))).toBe(false);

    publish(state.applyEvent(session, status));
    expect(conditions.canDeliver(agentSessionRefKey(ref))).toBe(false);
    const resolution = {
      type: "approval_resolved" as const,
      externalSessionId: childExternalSessionId,
      timestamp: "2026-07-17T10:02:01.000Z",
      requestId: "opaque-1",
    };
    const applied = state.applyPendingResolution(session, resolution);
    publish(applied.changes);
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "running", foregroundTurnActive: false },
    });
    expect(conditions.canDeliver(agentSessionRefKey(ref))).toBe(true);

    applied.rollback();
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "waiting_for_permission", foregroundTurnActive: false },
    });
    state.applyEvent(session, {
      type: "session_idle",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:02:02.000Z",
    });
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "waiting_for_permission", foregroundTurnActive: false },
    });
    publish(state.removeSession(childRef));
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "idle", foregroundTurnActive: false },
    });
    expect(conditions.canDeliver(agentSessionRefKey(ref))).toBe(true);
  });

  test("retains nested subagent ancestry from the emitting transcript", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const grandchildExternalSessionId = `${childExternalSessionId}::claude-subagent::grandchild-1`;

    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:02:00.000Z",
      part: {
        kind: "subagent",
        messageId: "root-assistant",
        partId: "claude-subagent:child-1",
        correlationKey: "child-1",
        status: "running",
        externalSessionId: childExternalSessionId,
      },
    });
    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: childExternalSessionId,
      timestamp: "2026-07-17T10:02:01.000Z",
      part: {
        kind: "subagent",
        messageId: "child-assistant",
        partId: "claude-subagent:grandchild-1",
        correlationKey: "grandchild-1",
        status: "running",
        externalSessionId: grandchildExternalSessionId,
      },
    });

    expect(state.readSnapshot({ ...ref, externalSessionId: childExternalSessionId })).toMatchObject(
      {
        type: "live",
        session: { parentExternalSessionId: "session-1" },
      },
    );
    expect(
      state.readSnapshot({ ...ref, externalSessionId: grandchildExternalSessionId }),
    ).toMatchObject({
      type: "live",
      session: { parentExternalSessionId: childExternalSessionId },
    });

    expect(state.removeSession(ref)).toEqual([
      { type: "session_removed", ref },
      {
        type: "session_removed",
        ref: { ...ref, externalSessionId: childExternalSessionId },
      },
      {
        type: "session_removed",
        ref: { ...ref, externalSessionId: grandchildExternalSessionId },
      },
    ]);
    expect(state.readSnapshot({ ...ref, externalSessionId: grandchildExternalSessionId })).toEqual({
      type: "missing",
      ref: { ...ref, externalSessionId: grandchildExternalSessionId },
    });
  });

  test.each([true, false])("keeps nested question blocking=%s on its owner", (blocking) => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    state.applyEvent(session, {
      type: "session_status",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:02:00.000Z",
      status: { type: "busy", message: null },
      foregroundTurnActive: false,
    });
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const childPart = {
      kind: "subagent" as const,
      messageId: "root-assistant",
      partId: "claude-subagent:child-1",
      correlationKey: "child-1",
      status: "running" as const,
      externalSessionId: childExternalSessionId,
    };
    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:02:00.000Z",
      part: childPart,
    });
    const grandchildExternalSessionId = `${childExternalSessionId}::claude-subagent::grandchild-1`;
    state.applyEvent(session, {
      type: "question_required",
      externalSessionId: grandchildExternalSessionId,
      parentExternalSessionId: childExternalSessionId,
      timestamp: "2026-07-17T10:02:01.000Z",
      requestId: "grandchild-question",
      questions: [{ header: "Check", question: "Continue?", options: [] }],
      blocking,
    });
    const activity = blocking ? "waiting_for_question" : "running";
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity, foregroundTurnActive: false, pendingQuestions: [] },
    });
    expect(state.readSnapshot({ ...ref, externalSessionId: childExternalSessionId })).toMatchObject(
      {
        type: "live",
        session: { activity, pendingQuestions: [] },
      },
    );
    expect(
      state.readSnapshot({ ...ref, externalSessionId: grandchildExternalSessionId }),
    ).toMatchObject({
      type: "live",
      session: {
        parentExternalSessionId: childExternalSessionId,
        pendingQuestions: [{ requestId: "grandchild-question", blocking }],
      },
    });
    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:02:02.000Z",
      part: { ...childPart, status: "completed" },
    });
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity, foregroundTurnActive: false },
    });
    state.applyEvent(session, {
      type: "question_resolved",
      externalSessionId: grandchildExternalSessionId,
      timestamp: "2026-07-17T10:02:03.000Z",
      requestId: "grandchild-question",
    });
    expect(state.readSnapshot({ ...ref, externalSessionId: childExternalSessionId })).toMatchObject(
      {
        type: "live",
        session: { activity: "idle", pendingQuestions: [] },
      },
    );
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "running", foregroundTurnActive: false },
    });
  });

  test("invalidates input and foreground facts throughout an unavailable session tree", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const childRef = { ...ref, externalSessionId: childExternalSessionId };
    const grandchildExternalSessionId = `${childExternalSessionId}::claude-subagent::grandchild-1`;
    const grandchildRef = { ...ref, externalSessionId: grandchildExternalSessionId };
    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: childExternalSessionId,
      timestamp: "2026-07-17T10:02:00.000Z",
      part: {
        kind: "subagent",
        messageId: "child-assistant",
        partId: "grandchild-part",
        correlationKey: "grandchild-1",
        externalSessionId: grandchildExternalSessionId,
        status: "running",
      },
    });
    state.applyEvent(session, {
      type: "approval_required",
      externalSessionId: childExternalSessionId,
      timestamp: "2026-07-17T10:02:01.000Z",
      requestId: "child-approval",
      requestType: "command_execution",
      title: "Approve Bash",
    });
    for (const currentRef of [ref, childRef, grandchildRef]) {
      state.applyEvent(session, {
        type: "session_status",
        externalSessionId: currentRef.externalSessionId,
        timestamp: "2026-07-17T10:02:02.000Z",
        status: { type: "busy", message: null },
        foregroundTurnActive: true,
      });
    }
    const reason = "Claude termination could not be confirmed. Inspect Claude Code and retry Stop.";
    const changes = state.applyEvent(session, {
      type: "session_context_error",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:02:03.000Z",
      message: reason,
      statusUnavailable: true,
    });
    expect(changes.filter((change) => change.type === "fault")).toEqual(
      [ref, childRef, grandchildRef].map((currentRef) => ({
        type: "fault",
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        operation: "claude-live-session.termination",
        ref: currentRef,
        message: reason,
        statusUnavailable: true,
      })),
    );
    state.applyEvent(session, {
      type: "session_context_updated",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:02:04.000Z",
      totalTokens: 100,
    });
    state.applyControlSummary(
      { runnerId: TEST_RUNNER_ID, workspaceId: "repo" },
      { ...summary, title: "Renamed session" },
      { keepActivity: true },
    );
    for (const currentRef of [ref, childRef, grandchildRef]) {
      const snapshot = state.readSnapshot(currentRef);
      expect(snapshot).toMatchObject({
        type: "live",
        session: { statusUnavailableReason: reason, pendingApprovals: [], pendingQuestions: [] },
      });
      expect(snapshot).not.toHaveProperty("session.foregroundTurnActive");
    }
    state.applyEvent(session, {
      type: "session_status",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-17T10:02:05.000Z",
      status: { type: "idle" },
      foregroundTurnActive: false,
    });
    expect(state.readSnapshot(ref)).not.toHaveProperty("session.statusUnavailableReason");
    expect(state.readSnapshot(grandchildRef)).toHaveProperty(
      "session.statusUnavailableReason",
      reason,
    );
  });

  test("drops late root and subagent events after release until an explicit resume", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const childExternalSessionId = "session-1::claude-subagent::child-1";

    expect(state.removeSession(ref)).toEqual([{ type: "session_removed", ref }]);
    expect(
      state.applyEvent(session, {
        type: "assistant_message",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:02:00.000Z",
        messageId: "late-root",
        message: "Late root response",
      }),
    ).toEqual([]);
    expect(
      state.applyEvent(session, {
        type: "approval_required",
        externalSessionId: childExternalSessionId,
        timestamp: "2026-07-17T10:02:01.000Z",
        requestId: "late-child",
        requestType: "command_execution",
        title: "Late child approval",
        parentExternalSessionId: "session-1",
        childExternalSessionId,
        subagentCorrelationKey: "child-1",
      }),
    ).toEqual([]);
    expect(state.readSnapshot(ref)).toEqual({ type: "missing", ref });

    expect(
      state.applyControlSummary(
        { runnerId: TEST_RUNNER_ID, workspaceId: "repo" },
        { ...summary, status: "running" },
      ),
    ).toContainEqual({
      type: "session_upsert",
      snapshot: expect.objectContaining({ activity: "running", ref }),
    });
    expect(
      state.applyEvent(session, {
        type: "assistant_message",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:02:02.000Z",
        messageId: "resumed-root",
        message: "Resumed response",
      }),
    ).toContainEqual({
      type: "transcript_event",
      event: expect.objectContaining({ messageId: "resumed-root" }),
    });
  });

  test("gives context that loaded before the session to its first snapshot", () => {
    const state = createClaudeLiveSessionState();
    const contextUsage = { totalTokens: 42, contextWindow: 200 };
    expect(state.applyLoadedContext(ref, contextUsage, state.contextRevision(ref))).toEqual({
      value: contextUsage,
      changes: [],
    });
    expect(
      state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary),
    ).toEqual([
      { type: "session_upsert", snapshot: expect.objectContaining({ ref, contextUsage }) },
    ]);
  });

  test("does not overwrite newer streamed context with an explicit load", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const revision = state.contextRevision(ref);
    state.applyEvent(session, {
      type: "session_context_updated",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:03:00.000Z",
      totalTokens: 99,
      contextWindow: 200,
    });

    expect(state.applyLoadedContext(ref, { totalTokens: 12 }, revision)).toEqual({
      value: { totalTokens: 99, contextWindow: 200 },
      changes: [],
    });
  });

  test("advances context revisions only for streamed context events", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const revision = state.contextRevision(ref);

    state.applyLoadedContext(ref, { totalTokens: 100, contextWindow: 200 }, revision);
    state.applyEvent(session, {
      type: "session_status",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:03:00.000Z",
      status: { type: "busy", message: null },
    });
    expect(state.contextRevision(ref)).toBe(revision);

    state.applyEvent(session, {
      type: "session_context_updated",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:03:01.000Z",
      totalTokens: 100,
      contextWindow: 200,
    });
    expect(state.contextRevision(ref)).toBe(revision + 1);
  });

  test("scopes context refresh errors to the affected session", () => {
    const state = createClaudeLiveSessionState();

    expect(
      state.applyEvent(session, {
        type: "session_context_error",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:03:02.000Z",
        message: "Context refresh timed out.",
      }),
    ).toEqual([
      {
        type: "fault",
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        operation: "claude-live-session.load-context",
        message: "Context refresh timed out.",
        ref,
      },
    ]);
  });

  test("ignores late context refresh errors after session removal", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    state.removeSession(ref);

    expect(
      state.applyEvent(session, {
        type: "session_context_error",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:03:03.000Z",
        message: "Context refresh was interrupted.",
      }),
    ).toEqual([]);
  });

  test("keeps a no-message session idle when its start event arrives", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);

    expect(
      state.applyEvent(session, {
        type: "session_started",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:03:04.000Z",
        message: "Started build session",
      }),
    ).toEqual([
      {
        type: "transcript_event",
        event: expect.objectContaining({ type: "session_started" }),
      },
    ]);
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
  });

  test("keeps current session state after a recoverable turn error", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary(
      { runnerId: TEST_RUNNER_ID, workspaceId: "repo" },
      { ...summary, status: "running" },
    );

    expect(
      state.applyEvent(session, {
        type: "turn_error",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:03:05.000Z",
        message: "Claude turn failed.",
      }),
    ).toEqual([
      {
        type: "transcript_event",
        event: expect.objectContaining({ type: "turn_error" }),
      },
    ]);
    state.applyEvent(session, {
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:03:06.000Z",
    });
    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
  });

  test("removes subagent snapshots owned by a retracted assistant message", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const childRef = { ...ref, externalSessionId: childExternalSessionId };
    const grandchildExternalSessionId = `${childExternalSessionId}::claude-subagent::grandchild-1`;
    const grandchildRef = { ...ref, externalSessionId: grandchildExternalSessionId };
    const retainedChildExternalSessionId = "session-1::claude-subagent::child-2";
    const retainedChildRef = { ...ref, externalSessionId: retainedChildExternalSessionId };

    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:03:05.000Z",
      part: {
        kind: "subagent",
        messageId: "assistant-with-subagent",
        partId: "claude-subagent:child-1",
        correlationKey: "child-1",
        status: "running",
        externalSessionId: childExternalSessionId,
      },
    });
    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: childExternalSessionId,
      timestamp: "2026-07-17T10:03:05.000Z",
      part: {
        kind: "subagent",
        messageId: "child-assistant",
        partId: "claude-subagent:grandchild-1",
        correlationKey: "grandchild-1",
        status: "running",
        externalSessionId: grandchildExternalSessionId,
      },
    });
    state.applyEvent(session, {
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:03:05.000Z",
      part: {
        kind: "subagent",
        messageId: "unrelated-assistant",
        partId: "claude-subagent:child-2",
        correlationKey: "child-2",
        status: "running",
        externalSessionId: retainedChildExternalSessionId,
      },
    });
    expect(state.readSnapshot(childRef)).toMatchObject({ type: "live" });

    expect(
      state.applyEvent(session, {
        type: "transcript_retracted",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:03:06.000Z",
        messageIds: ["assistant-with-subagent"],
      }),
    ).toEqual([
      {
        type: "transcript_event",
        event: expect.objectContaining({
          type: "transcript_retracted",
          messageIds: ["assistant-with-subagent"],
        }),
      },
      { type: "session_removed", ref: childRef },
      { type: "session_removed", ref: grandchildRef },
    ]);
    expect(state.readSnapshot(ref)).toMatchObject({ type: "live" });
    expect(state.readSnapshot(childRef)).toEqual({ type: "missing", ref: childRef });
    expect(state.readSnapshot(grandchildRef)).toEqual({
      type: "missing",
      ref: grandchildRef,
    });
    expect(state.readSnapshot(retainedChildRef)).toMatchObject({ type: "live" });
  });

  test("removes current session state after a terminal stream finish", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary(
      { runnerId: TEST_RUNNER_ID, workspaceId: "repo" },
      { ...summary, status: "running" },
    );

    expect(
      state.applyEvent(session, {
        type: "session_finished",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:03:05.000Z",
        message: "Claude stream failed.",
      }),
    ).toEqual([
      {
        type: "transcript_event",
        event: expect.objectContaining({ type: "session_finished" }),
      },
      { type: "session_removed", ref },
    ]);
    expect(state.readSnapshot(ref)).toEqual({ type: "missing", ref });
  });

  test("keeps an independent fork when its source session finishes", () => {
    const state = createClaudeLiveSessionState();
    const forkExternalSessionId = "session-fork";
    const forkRef = { ...ref, externalSessionId: forkExternalSessionId };
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const childRef = { ...ref, externalSessionId: childExternalSessionId };
    const forkSummary = { ...summary, externalSessionId: forkExternalSessionId };
    const forkSession: ClaudeSessionContext = {
      ...session,
      externalSessionId: forkExternalSessionId,
      summary: forkSummary,
    };

    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, forkSummary, {
      parentExternalSessionId: "session-1",
    });
    state.applyEvent(session, {
      type: "approval_required",
      externalSessionId: childExternalSessionId,
      timestamp: "2026-07-17T10:02:00.000Z",
      requestId: "child-approval",
      requestType: "command_execution",
      title: "Approve Bash",
      parentExternalSessionId: "session-1",
      childExternalSessionId,
      subagentCorrelationKey: "child-1",
    });

    const changes = state.applyEvent(session, {
      type: "session_finished",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:03:05.000Z",
      message: "Source session finished.",
    });

    expect(changes).toContainEqual({ type: "session_removed", ref });
    expect(changes).toContainEqual({ type: "session_removed", ref: childRef });
    expect(changes).not.toContainEqual({ type: "session_removed", ref: forkRef });
    expect(state.readSnapshot(forkRef)).toMatchObject({
      type: "live",
      session: { parentExternalSessionId: "session-1" },
    });
    expect(
      state.applyEvent(forkSession, {
        type: "assistant_message",
        externalSessionId: forkExternalSessionId,
        timestamp: "2026-07-17T10:03:06.000Z",
        messageId: "fork-assistant",
        message: "Fork is still live.",
      }),
    ).toContainEqual({
      type: "transcript_event",
      event: expect.objectContaining({ messageId: "fork-assistant" }),
    });
  });

  test("replaces stale current context when no newer context update arrives", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const firstRevision = state.contextRevision(ref);
    state.applyLoadedContext(ref, { totalTokens: 99, contextWindow: 200 }, firstRevision);
    const refreshRevision = state.contextRevision(ref);

    expect(
      state.applyLoadedContext(ref, { totalTokens: 120, contextWindow: 200 }, refreshRevision),
    ).toMatchObject({
      value: { totalTokens: 120, contextWindow: 200 },
      changes: [{ type: "session_upsert" }],
    });
  });

  test("keeps current context when a direct context read returns null", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    const firstRevision = state.contextRevision(ref);
    state.applyLoadedContext(ref, { totalTokens: 99, contextWindow: 200 }, firstRevision);

    expect(state.applyLoadedContext(ref, null, state.contextRevision(ref))).toEqual({
      value: { totalTokens: 99, contextWindow: 200 },
      changes: [],
    });
  });

  test("preserves current activity when an already-live session is resumed", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary(
      { runnerId: TEST_RUNNER_ID, workspaceId: "repo" },
      { ...summary, status: "running" },
    );
    state.applyEvent(session, {
      type: "approval_required",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:02:00.000Z",
      requestId: "approval-1",
      requestType: "command_execution",
      title: "Approve Bash",
    });

    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary, {
      keepActivity: true,
    });

    expect(state.readSnapshot(ref)).toMatchObject({
      type: "live",
      session: {
        activity: "waiting_for_permission",
        pendingApprovals: [{ requestId: "approval-1" }],
      },
    });
  });

  test("publishes assistant duration through the normalized transcript", () => {
    const state = createClaudeLiveSessionState();
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);

    expect(
      state.applyEvent(session, {
        type: "assistant_message",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:04:00.000Z",
        messageId: "assistant-1",
        message: "Done",
        durationMs: 4_200,
      }),
    ).toContainEqual({
      type: "transcript_event",
      event: expect.objectContaining({
        type: "assistant_message",
        messageId: "assistant-1",
        durationMs: 4_200,
      }),
    });
  });

  test("publishes the authoritative slash-command replacement catalog", () => {
    const state = createClaudeLiveSessionState();
    const catalog = {
      commands: [
        {
          id: "review",
          trigger: "review",
          title: "review",
          source: "command" as const,
          hints: [],
        },
      ],
    };

    expect(
      state.applyEvent(session, {
        type: "runtime_slash_commands_changed",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:05:00.000Z",
        catalog,
      }),
    ).toEqual([
      {
        type: "slash_command_catalog_updated",
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        catalog,
      },
    ]);
  });

  describe("with sessions from two repositories", () => {
    const otherSummary = {
      ...summary,
      externalSessionId: "session-2",
      workingDirectory: "/other-repo",
      title: "Other repo session",
      sessionAssociation: { kind: "repository", workspaceId: "repo" },
    } as const satisfies AgentSessionSummary;
    const otherSession: ClaudeSessionContext = {
      ...session,
      externalSessionId: "session-2",
      input: {
        ...session.input,
        runnerId: TEST_RUNNER_ID,
        workspaceId: "other-repo",
        workingDirectory: "/other-repo",
        sessionScope: { kind: "repository", workspaceId: "repo" },
      },
      startedAt: otherSummary.startedAt,
      summary: otherSummary,
    };
    const otherRef = {
      ...claudeOtherRepoScope,
      workingDirectory: "/other-repo",
      externalSessionId: "session-2",
    };

    const createTwoRepositoryState = () => {
      const state = createClaudeLiveSessionState();
      state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
      state.applyControlSummary(
        { runnerId: TEST_RUNNER_ID, workspaceId: "other-repo" },
        otherSummary,
      );
      return state;
    };

    test("lists the sessions of every repository with their request refs", () => {
      const state = createTwoRepositoryState();

      expect(state.listSnapshots().map((snapshot) => snapshot.ref)).toEqual([ref, otherRef]);
      expect(state.readSnapshot(otherRef)).toMatchObject({
        type: "live",
        session: {
          ref: otherRef,
          title: "Other repo session",
          repositoryScope: { kind: "repository", workspaceId: "repo" },
        },
      });
    });

    test("routes catalog updates and context faults to the repository of the session", () => {
      const state = createTwoRepositoryState();
      const catalog = { commands: [] };

      expect(
        state.applyEvent(otherSession, {
          type: "runtime_slash_commands_changed",
          externalSessionId: "session-2",
          timestamp: "2026-07-17T10:05:00.000Z",
          catalog,
        }),
      ).toEqual([
        {
          type: "slash_command_catalog_updated",
          ...claudeOtherRepoScope,
          workingDirectory: "/other-repo",
          catalog,
        },
      ]);
      expect(
        state.applyEvent(otherSession, {
          type: "session_context_error",
          externalSessionId: "session-2",
          timestamp: "2026-07-17T10:05:01.000Z",
          message: "Context refresh failed.",
        }),
      ).toEqual([
        {
          type: "fault",
          runnerId: TEST_RUNNER_ID,
          workspaceId: "other-repo",
          operation: "claude-live-session.load-context",
          message: "Context refresh failed.",
          ref: otherRef,
        },
      ]);
    });

    test("releases the sessions of every repository", () => {
      const state = createTwoRepositoryState();

      expect(state.release()).toEqual([ref, otherRef]);
      expect(state.listSnapshots()).toEqual([]);
    });
  });

  const deniedToolPart = (
    externalSessionId: string,
    fields: { readonly error: string; readonly denial?: { source: "auto_mode"; reason: string } },
  ): AgentEvent => ({
    type: "assistant_part",
    externalSessionId,
    timestamp: "2026-11-21T10:00:00.000Z",
    part: {
      kind: "tool",
      messageId: "message-1",
      partId: "tool-1",
      callId: "tool-1",
      tool: "Bash",
      toolType: "bash",
      status: "error",
      ...fields,
    },
  });

  const toolDenials = (changes: readonly AgentSessionLiveAdapterChange[]) =>
    changes.flatMap((change) =>
      change.type === "transcript_event" &&
      change.event.type === "assistant_part" &&
      change.event.part.kind === "tool"
        ? [change.event.part.denial]
        : [],
    );

  test("offers Allow for a main-session auto mode denial and tracks its state", () => {
    const state = createClaudeLiveSessionState();
    const denial = { source: "auto_mode" as const, reason: "[Force Push]" };
    const current: ClaudeSessionContext = {
      ...session,
      toolDenialsByCallId: new Map([
        [
          "tool-1",
          {
            denial,
            allow: {
              consent:
                claudeDeniedActionConsent({
                  toolName: "Bash",
                  input: { command: "git push -f" },
                }) ?? "",
            },
          },
        ],
      ]),
    };
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    state.applyEvent(current, deniedToolPart("session-1", { error: "Denied.", denial }));
    expect(state.listSnapshots()[0]?.deniedActions).toEqual([
      { callId: "tool-1", state: "available" },
    ]);
    // A later emission of the call keeps its denial.
    expect(
      toolDenials(state.applyEvent(current, deniedToolPart("session-1", { error: "Denied." }))),
    ).toEqual([denial]);

    expect(state.beginDeniedActionAllow(ref, "tool-1").value).toBe("accepted");
    expect(state.listSnapshots()[0]?.deniedActions).toEqual([
      { callId: "tool-1", state: "sending" },
    ]);
    expect(state.beginDeniedActionAllow(ref, "tool-1")).toEqual({ value: "sending", changes: [] });
    state.settleDeniedActionAllow(ref, "tool-1", "The CLI stopped.");
    expect(state.listSnapshots()[0]?.deniedActions).toEqual([
      { callId: "tool-1", state: "available", failure: "The CLI stopped." },
    ]);
    expect(state.beginDeniedActionAllow(ref, "tool-1").value).toBe("accepted");
    state.settleDeniedActionAllow(ref, "tool-1");
    expect(state.listSnapshots()[0]?.deniedActions).toEqual([
      { callId: "tool-1", state: "allowed" },
    ]);
    expect(state.beginDeniedActionAllow(ref, "tool-1").value).toBe("allowed");
    expect(state.beginDeniedActionAllow(ref, "other-call").value).toBe("missing");

    state.applyEvent(current, {
      type: "session_finished",
      externalSessionId: "session-1",
      timestamp: "2026-11-21T10:01:00.000Z",
      message: "Claude Agent SDK session stream ended.",
    });
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    expect(state.listSnapshots()[0]?.deniedActions).toBeUndefined();
  });

  test("shows a subagent denial without Allow", () => {
    const state = createClaudeLiveSessionState();
    const denial = { source: "read_only_role" as const, reason: "Tool Bash is disabled." };
    const current: ClaudeSessionContext = {
      ...session,
      toolDenialsByCallId: new Map([["tool-1", { denial }]]),
    };
    state.applyControlSummary({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }, summary);
    expect(
      toolDenials(state.applyEvent(current, deniedToolPart("child-1", { error: "Denied." }))),
    ).toEqual([denial]);
    expect(state.listSnapshots().every((snapshot) => !snapshot.deniedActions)).toBe(true);
  });
});
