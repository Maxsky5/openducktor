import { expect, test } from "bun:test";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  AgentSessionTranscriptEvent,
} from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSessionFactProducer } from "./session-fact-producer";

test("restore, metadata reads, and idle connection cleanup report no activity", async () => {
  const h = setup();
  const existing = h.snapshot({ pendingQuestions: [{ requestId: "old", questions: [] }] });
  await h.observe({
    type: "snapshot",
    messageQueues: [],
    runnerId: h.ref.runnerId,
    workspaceId: h.ref.workspaceId,
    sessions: [existing],
  });
  await h.observe(
    {
      type: "session_upsert",
      session: {
        ...existing,
        title: "Renamed",
        model: { providerId: "anthropic", modelId: "opus" },
      },
    },
    "baseline",
  );
  await h.transcript({ type: "session_started", message: "Restored" }, 9_000, "baseline");
  await h.transcript(
    { type: "assistant_message", messageId: "restored", message: "Old reply" },
    9_000,
    "baseline",
  );
  await h.transcript({ type: "session_status", status: { type: "idle" } }, 9_000);
  await h.transcript({ type: "session_finished", message: "Connection stopped" }, 10_000);
  await h.observe({ type: "session_removed", ref: h.ref });
  expect(h.facts).toEqual([]);
});

test("reports turn boundaries without activity for streamed text", async () => {
  const h = setup();
  await h.observe({
    type: "snapshot",
    messageQueues: [],
    runnerId: h.ref.runnerId,
    workspaceId: h.ref.workspaceId,
    sessions: [h.snapshot()],
  });
  await h.transcript(
    { type: "user_message", messageId: "user", message: "Continue", parts: [], state: "read" },
    3_000,
  );
  for (let index = 0; index < 1_000; index++) {
    await h.transcript({ type: "assistant_delta", channel: "text", delta: "text" }, 4_000);
  }
  await h.transcript({ type: "assistant_message", messageId: "draft", message: "Draft" }, 5_000);
  await h.transcript({ type: "transcript_retracted", messageIds: ["draft"] }, 5_100);
  expect(h.activity()).toEqual([3_000]);
  await h.transcript({ type: "assistant_message", messageId: "answer", message: "Done" }, 6_000);
  await h.observe({ type: "session_upsert", session: h.snapshot() });
  await h.transcript({ type: "session_idle", turnOutcome: "completed" }, 7_000);
  await h.transcript({ type: "session_status", status: { type: "idle" } }, 9_000);
  await h.transcript({ type: "session_finished", message: "Connection stopped" }, 10_000);
  expect(h.activity()).toEqual([3_000, 6_000, 7_000]);
  // The accepted message comes first: it saves the chat activity with the chat title.
  expect(h.facts.map(({ kind }) => kind)).toEqual([
    "user_message_accepted",
    "session_activity",
    "session_activity",
    "turn_ended",
    "session_activity",
  ]);
  expect(h.facts[3]).toEqual({
    kind: "turn_ended",
    ref: h.ref,
    completedAtMs: 6_000,
    outcome: "completed",
    turn: {
      userMessageId: "user",
      durationMs: 3_000,
      finalMessageId: "answer",
      interruption: null,
    },
  });
});

test("new input requests on subagents report the root, but repeated requests and baselines do not", async () => {
  const h = setup();
  const child = h.snapshot({
    ref: { ...h.ref, externalSessionId: "child" },
    parentExternalSessionId: h.ref.externalSessionId,
    activity: "running",
  });
  await h.observe({
    type: "snapshot",
    messageQueues: [],
    runnerId: h.ref.runnerId,
    workspaceId: h.ref.workspaceId,
    sessions: [h.snapshot(), child],
  });
  const permission = {
    ...child,
    activity: "waiting_for_permission" as const,
    pendingApprovals: [
      { requestId: "permit", requestType: "command_execution" as const, title: "Run command" },
    ],
  };
  await h.observe({ type: "session_upsert", session: permission }, "live", 12_000);
  await h.observe({ type: "session_upsert", session: permission }, "live", 13_000);
  await h.observe(
    {
      type: "session_upsert",
      session: {
        ...child,
        activity: "waiting_for_question",
        pendingQuestions: [{ requestId: "ask", requestInstanceId: "first", questions: [] }],
      },
    },
    "live",
    14_000,
  );
  await h.observe(
    {
      type: "session_upsert",
      session: {
        ...child,
        activity: "waiting_for_question",
        pendingQuestions: [{ requestId: "ask", requestInstanceId: "second", questions: [] }],
      },
    },
    "live",
    15_000,
  );
  await h.observe({ type: "session_upsert", session: child }, "baseline", 16_000);
  expect(h.facts).toEqual(
    [12_000, 14_000, 15_000].map((atMs) => ({ kind: "session_activity", rootRef: h.ref, atMs })),
  );
});

test("fails on a cycle of parent links", async () => {
  const h = setup();
  const first = h.snapshot({
    ref: { ...h.ref, externalSessionId: "first" },
    parentExternalSessionId: "second",
  });
  const second = h.snapshot({
    ref: { ...h.ref, externalSessionId: "second" },
    parentExternalSessionId: "first",
  });
  await h.observe({
    type: "snapshot",
    messageQueues: [],
    runnerId: h.ref.runnerId,
    workspaceId: h.ref.workspaceId,
    sessions: [first, second],
  });
  const failed = await Effect.runPromise(
    Effect.flip(
      h.producer.observe({
        type: "transcript_event",
        event: {
          type: "session_error",
          message: "Failed",
          sessionRef: first.ref,
          externalSessionId: "first",
          timestamp: new Date(1_000).toISOString(),
        },
      }),
    ),
  );
  expect(failed.message).toBe("Session parent links contain a cycle.");
  expect(h.facts).toEqual([]);
});

test("reports foreground completion and final output before background activity becomes idle", async () => {
  const h = setup();
  await h.observe({
    type: "session_upsert",
    session: h.snapshot({ activity: "running", foregroundTurnActive: true }),
  });
  await h.transcript(
    { type: "assistant_message", messageId: "answer", message: "Background work continues" },
    6_000,
  );
  expect(h.activity()).toEqual([]);
  await h.transcript(
    {
      type: "session_turn_finished",
      completionId: "result",
      messageIds: [],
      turnOutcome: "completed",
    },
    7_000,
  );
  expect(h.activity()).toEqual([7_000, 6_000]);
  // The runner saw no accepted message of this run.
  expect(h.facts[0]).toEqual({
    kind: "turn_ended",
    ref: h.ref,
    completedAtMs: 7_000,
    outcome: "completed",
    turn: null,
  });
  await h.observe({
    type: "session_upsert",
    session: h.snapshot({ activity: "running", foregroundTurnActive: false }),
  });
  await h.transcript(
    {
      type: "session_status",
      status: { type: "busy", message: null },
      foregroundTurnActive: false,
    },
    8_000,
  );
  expect(h.activity()).toEqual([7_000, 6_000]);
});

test("reports a turn only for an accepted live user message", async () => {
  const h = setup();
  await h.transcript(
    { type: "user_message", messageId: "old", message: "Old", parts: [], state: "read" },
    1_000,
    "baseline",
  );
  await h.transcript(
    { type: "user_message", messageId: "u1", message: "Hi", parts: [], state: "pending" },
    2_000,
  );
  await h.transcript(
    {
      type: "user_message",
      messageId: "u1",
      message: "Hi",
      parts: [{ kind: "text", text: "/goal Ship the release" }],
      state: "read",
    },
    3_000,
  );
  await h.transcript({ type: "assistant_message", messageId: "a1", message: "Done" }, 4_000);
  await h.transcript({ type: "session_idle", turnOutcome: "completed" }, 5_000);

  expect(h.facts.filter(({ kind }) => kind !== "session_activity")).toEqual([
    {
      kind: "user_message_accepted",
      ref: h.ref,
      userMessageId: "u1",
      userMessageHash: expect.any(String),
      startedAtMs: 3_000,
      model: null,
      titleText: "Ship the release",
    },
    {
      kind: "turn_ended",
      ref: h.ref,
      completedAtMs: 4_000,
      outcome: "completed",
      turn: { userMessageId: "u1", durationMs: 1_000, finalMessageId: "a1", interruption: null },
    },
  ]);
});

test("removal of an active session reports its activity", async () => {
  const h = setup();
  await h.observe({ type: "session_upsert", session: h.snapshot({ activity: "running" }) });
  await h.observe({ type: "session_removed", ref: h.ref }, "live", 11_000);
  await h.observe({ type: "session_upsert", session: h.snapshot({ activity: "running" }) });
  await h.observe({ type: "session_removed", ref: h.ref }, "baseline", 12_000);
  expect(h.facts).toEqual([{ kind: "session_activity", rootRef: h.ref, atMs: 11_000 }]);
});

type EventInput = AgentSessionTranscriptEvent extends infer Event
  ? Event extends AgentSessionTranscriptEvent
    ? Omit<Event, "sessionRef" | "externalSessionId" | "timestamp">
    : never
  : never;

const setup = () => {
  const ref = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "claude" as const,
    workingDirectory: "/repo",
    externalSessionId: "session-1",
  };
  const facts: SessionFact[] = [];
  const producer = createSessionFactProducer(
    (fact) =>
      Effect.sync(() => {
        facts.push(fact);
      }),
    () => true,
  );
  const observe = (
    envelope: AgentSessionLiveEnvelope,
    provenance: "baseline" | "live" = "live",
    now?: number,
  ) =>
    Effect.runPromise(
      now === undefined
        ? producer.observe(envelope, provenance)
        : TestClock.setTime(now).pipe(
            Effect.andThen(producer.observe(envelope, provenance)),
            Effect.provide(TestClock.layer()),
          ),
    );
  return {
    ref,
    facts,
    producer,
    activity: () => facts.flatMap((fact) => (fact.kind === "session_activity" ? [fact.atMs] : [])),
    observe,
    transcript: (
      event: EventInput,
      at: number,
      provenance: "baseline" | "live" = "live",
      sessionRef = ref,
    ) =>
      observe(
        {
          type: "transcript_event",
          event: {
            ...event,
            sessionRef,
            externalSessionId: sessionRef.externalSessionId,
            timestamp: new Date(at).toISOString(),
          },
        },
        provenance,
      ),
    snapshot: (overrides: Partial<AgentSessionLiveSnapshot> = {}): AgentSessionLiveSnapshot => ({
      ref,
      title: "Activity",
      startedAt: new Date(1_000).toISOString(),
      activity: "idle",
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
      ...overrides,
    }),
  };
};
