import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveEnvelope, AgentSessionTranscriptEvent } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSessionSendTracker, sessionSendTargetKey } from "./session-send-tracker";

const sessionRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo",
  externalSessionId: "target",
};
const target = sessionSendTargetKey(sessionRef);
const base = {
  sessionRef,
  externalSessionId: "target",
  timestamp: "2026-12-01T00:00:01Z",
};
const transcript = (event: AgentSessionTranscriptEvent): AgentSessionLiveEnvelope => ({
  type: "transcript_event",
  event,
});
const userMessage = (submissionId: string, state: "queued" | "read") =>
  transcript({
    ...base,
    type: "user_message",
    messageId: `user-${submissionId}`,
    message: "hi",
    parts: [],
    state,
    submissionId,
  });

describe("session send tracker", () => {
  test("follows a send from its message to the final reply of its run", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(userMessage("send-1", "read"));
    expect(tracker.get("send-1")).toMatchObject({ state: "accepted", messageId: "user-send-1" });
    tracker.observe(
      transcript({ ...base, type: "assistant_message", messageId: "a1", message: "First" }),
    );
    tracker.observe(
      transcript({
        ...base,
        type: "assistant_message",
        messageId: "a2",
        message: "Final",
        timestamp: "2026-12-01T00:00:02Z",
      }),
    );
    tracker.observe(transcript({ ...base, type: "session_idle", turnOutcome: "completed" }));
    expect(tracker.get("send-1")).toEqual({
      state: "ended",
      target,
      messageId: "user-send-1",
      outcome: "completed",
      completedAt: "2026-12-01T00:00:02.000Z",
      reply: { messageId: "a2", text: "Final" },
      error: null,
    });
  });

  test("follows a turn through a session error to its reply", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(userMessage("send-1", "read"));
    tracker.observe(transcript({ ...base, type: "session_error", message: "Request failed" }));
    expect(tracker.get("send-1")).toMatchObject({ state: "accepted" });
    tracker.observe(
      transcript({ ...base, type: "assistant_message", messageId: "a1", message: "Done" }),
    );
    tracker.observe(transcript({ ...base, type: "session_idle", turnOutcome: "completed" }));
    expect(tracker.get("send-1")).toMatchObject({
      state: "ended",
      outcome: "completed",
      reply: { messageId: "a1", text: "Done" },
      error: null,
    });
  });

  test("ends an accepted send as stopped when the user stops its session", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(userMessage("send-1", "read"));
    tracker.observe(transcript({ ...base, type: "session_finished", message: "Session stopped" }));
    tracker.observe({ type: "session_removed", ref: sessionRef });
    expect(tracker.get("send-1")).toMatchObject({
      state: "ended",
      outcome: "interrupted",
      error: null,
    });
  });

  test("ends an accepted send as failed when its session finishes after an error", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(userMessage("send-1", "read"));
    tracker.observe(transcript({ ...base, type: "session_error", message: "Stream closed" }));
    tracker.observe(transcript({ ...base, type: "session_finished", message: "Stream closed" }));
    expect(tracker.get("send-1")).toMatchObject({
      state: "ended",
      outcome: "failed",
      error: "Stream closed",
    });
  });

  test("ends an accepted send as failed when its session closes after an error", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(userMessage("send-1", "read"));
    tracker.observe(transcript({ ...base, type: "session_error", message: "Stream closed" }));
    tracker.observe({ type: "session_removed", ref: sessionRef });
    expect(tracker.get("send-1")).toMatchObject({
      state: "ended",
      outcome: "failed",
      error: "Stream closed",
    });
  });

  test("keeps an inbox message out of the running turn", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(userMessage("send-1", "queued"));
    tracker.observe(transcript({ ...base, type: "session_idle", turnOutcome: "completed" }));
    expect(tracker.get("send-1")).toMatchObject({ state: "inbox" });
  });

  const queueWith = (
    entries: ReadonlyArray<{ submissionId: string; state: "queued" | "sending" }>,
    pause: { message: string } | null = null,
  ): AgentSessionLiveEnvelope => ({
    type: "message_queue_updated",
    queue: {
      target: { ...sessionRef, sessionScope: { kind: "repository", workspaceId: "ws" } },
      revision: 1,
      entries: entries.map(({ submissionId, state }) => ({
        state,
        submissionId,
        parts: [{ kind: "text" as const, text: "hi" }],
        queuedAt: "2026-12-01T00:00:00Z",
      })),
      pause,
    },
  });

  test("marks a queued send that leaves the queue unread as removed", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(queueWith([{ submissionId: "send-1", state: "queued" }]));
    tracker.observe(queueWith([]));
    expect(tracker.get("send-1")).toEqual({ state: "removed", target });
  });

  test("marks a send that the user removes from a paused queue as removed", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    const paused = { message: "You stopped the agent." };
    tracker.observe(
      queueWith(
        [
          { submissionId: "send-1", state: "queued" },
          { submissionId: "other", state: "queued" },
        ],
        paused,
      ),
    );
    tracker.observe(queueWith([{ submissionId: "other", state: "queued" }], paused));
    expect(tracker.get("send-1")).toEqual({ state: "removed", target });
  });

  test("keeps a send that the queue delivered before its live user message", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    tracker.observe(queueWith([{ submissionId: "send-1", state: "queued" }]));
    tracker.observe(queueWith([{ submissionId: "send-1", state: "sending" }]));
    tracker.observe(queueWith([]));
    expect(tracker.get("send-1")).toMatchObject({ state: "pending" });
    tracker.observe(userMessage("send-1", "read"));
    expect(tracker.get("send-1")).toMatchObject({ state: "accepted" });
  });

  test("follows an accepted command to the end of its turn", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, "turn");
    tracker.commandAccepted("send-1");
    expect(tracker.get("send-1")).toMatchObject({ state: "accepted" });
    tracker.observe(
      transcript({ ...base, type: "assistant_message", messageId: "a1", message: "READY" }),
    );
    tracker.observe(transcript({ ...base, type: "session_idle", turnOutcome: "completed" }));
    expect(tracker.get("send-1")).toMatchObject({
      state: "ended",
      outcome: "completed",
      reply: { messageId: "a1", text: "READY" },
    });
  });

  test("ends a goal action that starts no work when the runtime takes it", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, "no_turn");
    tracker.commandAccepted("send-1");
    expect(tracker.get("send-1")).toMatchObject({
      state: "ended",
      outcome: "completed",
      reply: null,
    });
  });

  test("accepts a command that the queue delivered, which has no live user message", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, "turn");
    tracker.observe(queueWith([{ submissionId: "send-1", state: "queued" }]));
    tracker.observe(queueWith([{ submissionId: "send-1", state: "sending" }]));
    tracker.observe(queueWith([]));
    expect(tracker.get("send-1")).toMatchObject({ state: "accepted" });
  });

  test("wakes a listener once, when a send of its session changes", () => {
    const tracker = createSessionSendTracker();
    tracker.track("send-1", target, null);
    let calls = 0;
    tracker.onNextChange(target, () => {
      calls += 1;
    });
    tracker.observe(
      transcript({ ...base, type: "assistant_message", messageId: "a0", message: "Hello" }),
    );
    expect(calls).toBe(0);
    tracker.observe(userMessage("send-1", "read"));
    tracker.observe(userMessage("send-1", "read"));
    expect(calls).toBe(1);
  });

  test("forgets the sends of a removed runner and wakes their waiters", () => {
    const tracker = createSessionSendTracker();
    const removed = sessionSendTargetKey({ ...sessionRef, runnerId: crypto.randomUUID() });
    tracker.track("kept", target, null);
    tracker.track("lost", removed, null);
    const woken: string[] = [];
    tracker.onNextChange(target, () => woken.push("kept"));
    tracker.onNextChange(removed, () => woken.push("lost"));
    tracker.retainRunners(new Set([TEST_RUNNER_ID]));
    expect(tracker.get("lost")).toBeUndefined();
    expect(tracker.get("kept")).toMatchObject({ state: "pending" });
    expect(woken).toEqual(["lost"]);
  });

  test("keeps at most its limit of sends", () => {
    const tracker = createSessionSendTracker(2);
    tracker.track("a", target, null);
    tracker.track("b", target, null);
    tracker.track("c", target, null);
    expect(tracker.get("a")).toBeUndefined();
    expect(tracker.get("c")).toBeDefined();
  });
});
