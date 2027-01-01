import { expect, test } from "bun:test";
import type { AgentSessionLiveEnvelope, AgentSessionTranscriptEvent } from "@openducktor/contracts";
import { createRuntimeStatusPublisher } from "../composition/node/shared/runtime-lifecycle-publisher";
import { TEST_RUNNER_ID } from "../test-support/runner-id";
import { observeTurn } from "./turn";

const timestamp = "2026-01-01T00:00:00Z";
const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "demo",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId: "parent",
} as const;
const base = { timestamp, sessionRef: ref, externalSessionId: ref.externalSessionId };

test("a named profile becomes ready without a default runtime event", async () => {
  const turn = observeTurn("codex-review", (text) => text);
  const publish = createRuntimeStatusPublisher(turn.eventBus, "host");
  publish(
    {
      id: "codex-review",
      runtimeKind: "codex",
      name: "Review",
      removed: false,
      revision: 1,
      status: {
        kind: "codex",
        state: "ready",
        enabled: true,
        configuredExecutablePath: "codex",
        effectiveExecutablePath: "/bin/codex",
        version: null,
        trigger: "host_startup",
        runtimeId: "run",
        startedAt: timestamp,
        updatedAt: timestamp,
        failure: null,
        revision: 1,
      },
    },
    null,
  );
  turn.fail("Missed the readiness event.");
  await turn.waitForRuntime();
});

test.each(["session_idle", "session_turn_finished"] as const)(
  "waits for the turn outcome on %s and ignores initial idle",
  async (type) => {
    const turn = observeTurn("codex", (text) => text);
    const emit = (event: AgentSessionTranscriptEvent) =>
      turn.eventBus.publish({
        channel: "openducktor://agent-session-live-event",
        payload: { type: "transcript_event", event },
      });
    emit({ ...base, type: "session_idle" });
    emit({ ...base, type: "assistant_message", messageId: "answer", message: "Done" });
    if (type === "session_idle") emit({ ...base, type, turnOutcome: "completed" });
    else
      emit({
        ...base,
        type,
        turnOutcome: "completed",
        messageIds: ["input"],
        completionId: "result",
      });
    turn.fail("Missed the turn outcome.");
    expect(await turn.waitForAnswer()).toEqual({ answer: "Done", nativeSubagents: 0 });
  },
);

test("a finished native subagent counts as a launch and does not end the parent turn", async () => {
  const turn = observeTurn("codex", (text) => text);
  const publish = (payload: AgentSessionLiveEnvelope) =>
    turn.eventBus.publish({ channel: "openducktor://agent-session-live-event", payload });
  const emit = (event: AgentSessionTranscriptEvent) => publish({ type: "transcript_event", event });
  const childRef = { ...ref, externalSessionId: "child" };
  const child = { ...base, sessionRef: childRef, externalSessionId: "child" };
  publish({
    type: "session_upsert",
    session: {
      ref: childRef,
      parentExternalSessionId: ref.externalSessionId,
      activity: "running",
      title: "Review",
      startedAt: timestamp,
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    },
  });
  for (const status of ["running", "completed"] as const)
    emit({
      ...base,
      type: "assistant_part",
      part: {
        kind: "subagent",
        messageId: "s",
        partId: "s",
        correlationKey: "s",
        externalSessionId: "child",
        status,
      },
    });
  emit({ ...child, type: "assistant_message", messageId: "report", message: "Child report" });
  emit({ ...child, type: "session_idle", turnOutcome: "completed" });
  emit({ ...base, type: "assistant_message", messageId: "answer", message: "Done" });
  emit({ ...base, type: "session_idle", turnOutcome: "completed" });
  expect(await turn.waitForAnswer()).toEqual({ answer: "Done", nativeSubagents: 1 });
});

test("a native subagent that did not start is not a launch", async () => {
  const turn = observeTurn("codex", (text) => text);
  const emit = (event: AgentSessionTranscriptEvent) =>
    turn.eventBus.publish({
      channel: "openducktor://agent-session-live-event",
      payload: { type: "transcript_event", event },
    });
  const row = { messageId: "s", partId: "s" };
  const call = { ...row, callId: "t", tool: "invoke_subagent", toolType: "generic" } as const;
  for (const status of ["running", "error"] as const) {
    const part = { kind: "subagent", ...row, correlationKey: "s", status } as const;
    emit({ ...base, type: "assistant_part", part });
    emit({ ...base, type: "assistant_part", part: { kind: "tool", ...call, status } });
  }
  emit({ ...base, type: "session_idle", turnOutcome: "completed" });
  expect(await turn.waitForAnswer()).toEqual({ answer: "", nativeSubagents: 0 });
});

test("counts an Antigravity subagent once from its tool call", async () => {
  const turn = observeTurn("antigravity", (text) => text);
  const emit = (event: AgentSessionTranscriptEvent) =>
    turn.eventBus.publish({
      channel: "openducktor://agent-session-live-event",
      payload: { type: "transcript_event", event },
    });
  const call = { messageId: "t", partId: "t", callId: "t", toolType: "generic" } as const;
  for (const status of ["running", "completed"] as const)
    emit({
      ...base,
      type: "assistant_part",
      part: { kind: "tool", ...call, tool: "invoke_subagent", status },
    });
  emit({ ...base, type: "session_idle", turnOutcome: "completed" });
  expect(await turn.waitForAnswer()).toEqual({ answer: "", nativeSubagents: 1 });
});
