import { expect, test } from "bun:test";
import { isAcceptedUserMessage, type AgentSessionTranscriptEvent } from "@openducktor/contracts";
import { type SessionFact } from "@openducktor/contracts/runner-link";
import { agentSessionMessageFingerprint } from "../../domain/agent-session-message-fingerprint";
import { createAgentSessionTurnRecorder } from "./agent-session-turn-recorder";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "session-1",
};
const model = { runtimeKind: "codex" as const, providerId: "openai", modelId: "gpt" };

/** A transcript event without the fields that `send` adds. */
type TranscriptEventInput = AgentSessionTranscriptEvent extends infer Event
  ? Event extends AgentSessionTranscriptEvent
    ? Omit<Event, "externalSessionId" | "sessionRef" | "timestamp">
    : never
  : never;

const setup = () => {
  const facts: SessionFact[] = [];
  const recorder = createAgentSessionTurnRecorder((fact) => facts.push(fact));
  const send = (input: TranscriptEventInput, seconds: number) => {
    const event: AgentSessionTranscriptEvent = {
      ...input,
      externalSessionId: ref.externalSessionId,
      sessionRef: ref,
      timestamp: new Date(seconds * 1000).toISOString(),
    };
    if (isAcceptedUserMessage(event)) recorder.start(event);
    else recorder.observe(event);
  };
  const ends = () => facts.filter((fact) => fact.kind === "turn_ended");
  return { send, facts, ends };
};

test("reports each accepted message and the end of the run on its last message", () => {
  const { send, facts, ends } = setup();
  send(
    { type: "user_message", messageId: "u1", message: "Hi", parts: [], state: "read", model },
    2,
  );
  send({ type: "user_message", messageId: "u1", message: "Hi", parts: [], state: "read" }, 3);
  send(
    { type: "user_message", messageId: "u2", message: "Also", parts: [], state: "read", model },
    4,
  );
  send({ type: "assistant_message", messageId: "a1", message: "Done" }, 9);
  send({ type: "session_idle", turnOutcome: "completed" }, 9);

  expect(facts[0]).toEqual({
    kind: "user_message_accepted",
    ref,
    userMessageId: "u1",
    userMessageHash: agentSessionMessageFingerprint("Hi"),
    startedAtMs: 2000,
    model,
    titleText: "",
  });
  // The server keeps the first start of a repeated user message.
  expect(
    facts.slice(0, 3).map((fact) => fact.kind === "user_message_accepted" && fact.userMessageId),
  ).toEqual(["u1", "u1", "u2"]);
  expect(ends()).toEqual([
    {
      kind: "turn_ended",
      ref,
      completedAtMs: 9000,
      outcome: "completed",
      turn: { userMessageId: "u2", durationMs: 7000, finalMessageId: "a1", interruption: null },
    },
  ]);
});

test("ends the running turn on its own message while a later message waits in the inbox", () => {
  const { send, ends } = setup();
  send({ type: "user_message", messageId: "u1", message: "Hi", parts: [], state: "read" }, 2);
  // The user cancels this queued message before the runtime reads it.
  send({ type: "user_message", messageId: "u2", message: "Later", parts: [], state: "queued" }, 3);
  send({ type: "transcript_retracted", messageIds: ["u2"] }, 4);
  send({ type: "assistant_message", messageId: "a1", message: "Done" }, 6);
  send({ type: "session_idle", turnOutcome: "completed" }, 6);

  expect(ends()).toMatchObject([{ turn: { userMessageId: "u1", durationMs: 4000 } }]);
});

test("reports the stop notice of a stopped run with no final reply", () => {
  const { send, ends } = setup();
  send({ type: "user_message", messageId: "u1", message: "Hi", parts: [], state: "read" }, 2);
  send({ type: "assistant_message", messageId: "a1", message: "Wor" }, 3);
  const interruption = { messageId: "stop-1", message: "Session stopped at your request." };
  send({ type: "session_idle", turnOutcome: "interrupted", interruption }, 5);

  expect(ends()).toEqual([
    {
      kind: "turn_ended",
      ref,
      completedAtMs: 3000,
      outcome: "interrupted",
      turn: { userMessageId: "u1", durationMs: 1000, finalMessageId: null, interruption },
    },
  ]);
});

test("reports a turn end without a turn when no accepted message started the run", () => {
  const { send, ends } = setup();
  send({ type: "session_idle", turnOutcome: "failed" }, 3);
  send({ type: "session_idle" }, 4);

  expect(ends()).toEqual([
    { kind: "turn_ended", ref, completedAtMs: 3000, outcome: "failed", turn: null },
  ]);
});
