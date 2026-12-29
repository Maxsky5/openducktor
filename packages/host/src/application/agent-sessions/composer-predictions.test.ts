import { describe, expect, test } from "bun:test";
import {
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type AgentSessionTranscriptEvent,
  formatMessageContextText,
} from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../effect/host-errors";
import type {
  AgentSessionLiveAdapterChange,
  AgentSessionLiveAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import { createComposerPredictions } from "./composer-predictions";
import { createSerialLane } from "../../effect/serial-gate";
import { createLiveWorkflowObservations } from "./live-workflow-observations";
import { liveSessionSnapshot } from "../../test-support/live-session-fixture";

const ref: AgentSessionLiveRef = {
  runnerId: "runner-1",
  workspaceId: "workspace-1",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId: "session-1",
};

const snapshot = (fields: Partial<AgentSessionLiveSnapshot> = {}) =>
  liveSessionSnapshot(ref, fields);

const base = {
  externalSessionId: ref.externalSessionId,
  timestamp: "2026-12-20T10:00:00.000Z",
  sessionRef: ref,
};

const live = (
  event: AgentSessionTranscriptEvent,
  provenance?: "baseline",
): AgentSessionLiveEnvelope =>
  provenance
    ? { type: "transcript_event", event, provenance }
    : { type: "transcript_event", event };

const userEvent = (
  message: string,
  fields: Partial<Extract<AgentSessionTranscriptEvent, { type: "user_message" }>> = {},
): AgentSessionTranscriptEvent => ({
  ...base,
  type: "user_message",
  messageId: crypto.randomUUID(),
  message,
  parts: [{ kind: "text", text: message }],
  state: "read",
  ...fields,
});
const userMessage = (...input: Parameters<typeof userEvent>) => live(userEvent(...input));
const idleEvent: AgentSessionTranscriptEvent = {
  ...base,
  type: "session_idle",
  turnOutcome: "completed",
};
const completed = live(idleEvent);

const createHarness = ({
  predictNextPrompt,
}: {
  predictNextPrompt?: AgentSessionLiveAdapterPort["predictNextPrompt"];
} = {}) => {
  const coordinator = createSerialLane();
  const observations = createLiveWorkflowObservations();
  const published: (AgentSessionLiveSnapshot["composerPrediction"] | null)[] = [];
  const logs: string[] = [];
  const requests: AgentSessionLiveRef[] = [];
  const predictions = createComposerPredictions({
    coordinator,
    observations,
    readSession: () =>
      Effect.succeed({ type: "live" as const, session: observations.project(snapshot()) }),
    publishChanges: (changes: ReadonlyArray<AgentSessionLiveAdapterChange>) =>
      Effect.sync(() => {
        for (const change of changes)
          if (change.type === "session_upsert")
            published.push(change.snapshot.composerPrediction ?? null);
      }),
    resolveAdapter: () =>
      Effect.succeed(
        predictNextPrompt
          ? {
              predictNextPrompt: (input: { ref: AgentSessionLiveRef }) => {
                requests.push(input.ref);
                return predictNextPrompt(input);
              },
            }
          : {},
      ),
    faultLog: (message) => Effect.sync(() => void logs.push(message)),
  });
  /** Lets background publications run, for a check that nothing happens. */
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) {
      await Bun.sleep(0);
      await Effect.runPromise(coordinator.run(Effect.void));
    }
  };
  /** Waits until background work reaches a state, so a slow machine cannot fail the check. */
  const until = async (reached: () => boolean) => {
    const deadline = Date.now() + 2_000;
    while (!reached()) {
      if (Date.now() > deadline) throw new Error("The composer prediction did not settle.");
      await Bun.sleep(1);
    }
  };
  const observe = (...envelopes: AgentSessionLiveEnvelope[]) => {
    for (const envelope of envelopes) predictions.observe(envelope);
  };
  const push = (text: string | null) =>
    predictions.accept({ type: "composer_prediction", ref, text });
  const current = () => observations.project(snapshot()).composerPrediction?.text ?? null;
  return { predictions, observe, push, current, settle, until, published, logs, requests };
};

const enabledHarness = async (options?: Parameters<typeof createHarness>[0]) => {
  const harness = createHarness(options);
  await Effect.runPromise(harness.predictions.setEnabled(true));
  harness.observe({ type: "session_upsert", session: snapshot() });
  return harness;
};

describe("composer predictions", () => {
  test.each([
    ["  Run the tests  ", "Run the tests"],
    ["   ", null],
    ["...", null],
    ["[OpenDucktor: the agent sent this]", null],
    // Codex shows an empty command result as `(no output)`, and a sample can copy it.
    ["(no output)", null],
    ["[empty]", null],
    ["Run the tests (unit only)", "Run the tests (unit only)"],
  ])("offers the pushed text %p as %p", async (text, expected) => {
    const harness = await enabledHarness();
    harness.observe(userMessage("Fix the bug"), completed);
    harness.push(text);

    expect(harness.current()).toBe(expected);
  });

  test("offers a pushed prediction after a completed user turn and publishes it", async () => {
    const harness = await enabledHarness();
    harness.observe(
      userMessage("Fix the bug"),
      { type: "session_upsert", session: snapshot({ activity: "running" }) },
      live({
        ...base,
        type: "session_turn_finished",
        completionId: "completion-1",
        messageIds: [],
        turnOutcome: "completed",
      }),
    );
    // Claude sends its suggestion after the result, while the session is still running.
    harness.observe({ type: "session_upsert", session: snapshot({ activity: "running" }) });
    harness.push("  Run the tests ");

    expect(harness.current()).toBe("Run the tests");
    await harness.until(() => harness.published.at(-1)?.text === "Run the tests");
  });

  test.each<[string, AgentSessionLiveEnvelope[]]>([
    [
      "a message from OpenDucktor tools",
      [
        userMessage(
          formatMessageContextText({
            sender: { kind: "tools" },
            body: [{ kind: "text", text: "Continue" }],
          }),
        ),
        completed,
      ],
    ],
    [
      "a message from an automation",
      [userMessage("Nightly run", { origin: { kind: "automation", name: "Nightly" } }), completed],
    ],
    [
      "a turn without a user message",
      [live({ ...base, type: "session_started", message: "" }), completed],
    ],
    [
      "a failed turn",
      [userMessage("Fix the bug"), live({ ...base, type: "session_idle", turnOutcome: "failed" })],
    ],
    [
      "an interrupted turn",
      [
        userMessage("Fix the bug"),
        live({ ...base, type: "session_idle", turnOutcome: "interrupted" }),
      ],
    ],
    [
      "a child session",
      [
        { type: "session_upsert", session: snapshot({ parentExternalSessionId: "parent" }) },
        userMessage("Fix the bug"),
        completed,
      ],
    ],
    [
      "an active goal",
      [
        {
          type: "session_upsert",
          session: snapshot({ goal: { objective: "Ship", status: "active" } }),
        },
        userMessage("Fix the bug"),
        completed,
      ],
    ],
    ["restored history", [live(userEvent("Fix the bug"), "baseline"), live(idleEvent, "baseline")]],
  ])("offers no prediction after %s", async (_label, envelopes) => {
    const harness = await enabledHarness();
    harness.observe(...envelopes);
    harness.push("Run the tests");
    await harness.settle();

    expect(harness.current()).toBeNull();
  });

  test.each<[string, AgentSessionLiveEnvelope[], string | null]>([
    [
      "a human turn that a tool message steers",
      [
        userMessage("Fix the bug"),
        userMessage(
          formatMessageContextText({
            sender: { kind: "tools" },
            body: [{ kind: "text", text: "A child session finished" }],
          }),
        ),
        completed,
      ],
      "Run the tests",
    ],
    [
      "an automation turn that a human message steers",
      [
        userMessage("Nightly run", { origin: { kind: "automation", name: "Nightly" } }),
        userMessage("Also check the logs"),
        completed,
      ],
      null,
    ],
  ])("lets the first message of %s decide the turn", async (_label, envelopes, expected) => {
    const harness = await enabledHarness();
    harness.observe(...envelopes);
    harness.push("Run the tests");

    expect(harness.current()).toBe(expected);
  });

  test.each([
    ["Review this image", null],
    ["Review the other image", "Review the other image"],
  ])("after a message with attachments, offers %p as %p", async (text, expected) => {
    const harness = await enabledHarness();
    harness.observe(
      userMessage("Review this image", {
        parts: [
          { kind: "text", text: "Review this image" },
          {
            kind: "attachment",
            attachment: { id: "a1", path: "/tmp/a.png", name: "a.png", kind: "image" },
          },
        ],
      }),
      completed,
    );
    harness.push(text);

    expect(harness.current()).toBe(expected);
  });

  test.each<[string, AgentSessionLiveEnvelope[]]>([
    ["a new user message", [userMessage("Next step")]],
    [
      "a snapshot that starts an execution episode",
      [
        {
          type: "session_upsert",
          session: snapshot({ activity: "running", executionEpisodeId: "episode-2" }),
        },
      ],
    ],
    ["the end of the session", [live({ ...base, type: "session_finished", message: "" })]],
    ["the removal of the session", [{ type: "session_removed", ref }]],
  ])("clears the prediction on %s", async (_label, envelopes) => {
    const harness = await enabledHarness();
    harness.observe(userMessage("Fix the bug"), completed);
    harness.push("Run the tests");
    expect(harness.current()).toBe("Run the tests");

    harness.observe(...envelopes);
    harness.push("Run the tests again");

    expect(harness.current()).toBeNull();
    await harness.until(() => harness.published.length > 0 && harness.published.at(-1) === null);
  });

  test("withdraws the prediction when the runtime sends no text", async () => {
    const harness = await enabledHarness();
    harness.observe(userMessage("Fix the bug"), completed);
    harness.push("Run the tests");
    harness.push(null);

    expect(harness.current()).toBeNull();
  });

  test("clears every prediction when the setting turns off and drops later texts", async () => {
    const harness = await enabledHarness();
    harness.observe(userMessage("Fix the bug"), completed);
    harness.push("Run the tests");

    await Effect.runPromise(harness.predictions.setEnabled(false));
    harness.push("Review the diff");

    expect(harness.current()).toBeNull();
    await harness.until(() => harness.published.length > 0 && harness.published.at(-1) === null);
  });

  test("clears the prediction of a session that a control ends", async () => {
    const harness = await enabledHarness();
    harness.observe(userMessage("Fix the bug"), completed);
    harness.push("Run the tests");

    await Effect.runPromise(harness.predictions.clear(ref));
    harness.push("Review the diff");

    expect(harness.current()).toBeNull();
  });

  test("requests a prediction on the idle end of an eligible turn", async () => {
    const harness = await enabledHarness({
      predictNextPrompt: () => Effect.succeed("Commit the change"),
    });
    harness.observe(userMessage("Fix the bug"), completed);

    await harness.until(() => harness.current() === "Commit the change");
    expect(harness.requests).toEqual([ref]);
  });

  test("requests a prediction when background work ends after a completed turn", async () => {
    const harness = await enabledHarness({
      predictNextPrompt: () => Effect.succeed("Commit the change"),
    });
    harness.observe(
      userMessage("Start the dev server"),
      live({
        ...base,
        type: "session_turn_finished",
        completionId: "completion-1",
        messageIds: [],
        turnOutcome: "completed",
      }),
    );
    await harness.settle();
    expect(harness.requests).toEqual([]);

    // The runtime reports the idle state with no turn outcome once the background command ends.
    harness.observe(
      live({ ...base, type: "session_idle" }),
      live({ ...base, type: "session_idle" }),
    );

    await harness.until(() => harness.current() === "Commit the change");
    expect(harness.requests).toEqual([ref]);
  });

  test("requests no prediction while the setting is off", async () => {
    const harness = createHarness({ predictNextPrompt: () => Effect.succeed("Commit") });
    harness.observe(userMessage("Fix the bug"), completed);
    await harness.settle();

    expect(harness.requests).toEqual([]);
  });

  test("applies the saved setting on initialize and stays off after a failed read", async () => {
    const harness = createHarness();
    await Effect.runPromise(harness.predictions.initialize(Effect.succeed(true)));
    expect(harness.predictions.enabled()).toBe(true);

    const failed = createHarness();
    const read = new HostOperationError({ operation: "test.read", message: "Locked." });
    const exit = await Effect.runPromiseExit(failed.predictions.initialize(Effect.fail(read)));
    expect(exit._tag).toBe("Failure");
    expect(failed.predictions.enabled()).toBe(false);
  });

  test("dispose interrupts a running request, so its result is never offered", async () => {
    const answer = Deferred.makeUnsafe<string | null>();
    const harness = await enabledHarness({ predictNextPrompt: () => Deferred.await(answer) });
    harness.observe(userMessage("Fix the bug"), completed);
    await harness.until(() => harness.requests.length === 1);

    await Effect.runPromise(harness.predictions.dispose());
    Deferred.doneUnsafe(answer, Effect.succeed("Run the tests"));
    await harness.settle();

    expect(harness.current()).toBeNull();
    expect(harness.logs).toEqual([]);
  });

  test("drops a result that arrives after a newer turn started", async () => {
    const answers = [Deferred.makeUnsafe<string | null>(), Deferred.makeUnsafe<string | null>()];
    let call = 0;
    const harness = await enabledHarness({
      predictNextPrompt: () => Deferred.await(answers[call++]!),
    });
    harness.observe(userMessage("Fix the bug"), completed);
    await harness.until(() => harness.requests.length === 1);
    harness.observe(userMessage("Next step"));
    Deferred.doneUnsafe(answers[0]!, Effect.succeed("Stale"));
    harness.observe(completed);
    // The request of the newer turn starts only after the stale request settled.
    await harness.until(() => harness.requests.length === 2);
    Deferred.doneUnsafe(answers[1]!, Effect.succeed("Run the tests"));

    await harness.until(() => harness.current() === "Run the tests");
    expect(harness.published.map((prediction) => prediction?.text)).not.toContain("Stale");
  });

  test("runs one request at a time and then requests the newest turn", async () => {
    const answers = [Deferred.makeUnsafe<string | null>(), Deferred.makeUnsafe<string | null>()];
    let call = 0;
    const harness = await enabledHarness({
      predictNextPrompt: () => Deferred.await(answers[call++]!),
    });
    harness.observe(userMessage("Fix the bug"), completed);
    await harness.until(() => harness.requests.length === 1);
    harness.observe(userMessage("Next step"), completed);
    await harness.settle();
    expect(harness.requests).toHaveLength(1);

    Deferred.doneUnsafe(answers[0]!, Effect.succeed("Stale"));
    await harness.until(() => harness.requests.length === 2);
    Deferred.doneUnsafe(answers[1]!, Effect.succeed("Run the tests"));

    await harness.until(() => harness.current() === "Run the tests");
  });

  test("logs a failed request and offers nothing", async () => {
    const harness = await enabledHarness({
      predictNextPrompt: () =>
        Effect.fail(
          new HostOperationError({ operation: "test.sample", message: "Method not found." }),
        ),
    });
    harness.observe(userMessage("Fix the bug"), completed);

    await harness.until(() => harness.logs.length > 0);
    expect(harness.current()).toBeNull();
    expect(harness.logs).toEqual([
      expect.stringContaining("Cannot predict the next prompt of session 'session-1'"),
    ]);
  });

  test("gives up on a stalled prediction after the deadline and unblocks the next turn", async () => {
    let call = 0;
    let interrupted = false;
    const harness = createHarness({
      predictNextPrompt: () => {
        call += 1;
        if (call === 1)
          return Effect.never.pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                interrupted = true;
              }),
            ),
          );
        return Effect.succeed("Run the tests");
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* harness.predictions.initialize(Effect.succeed(true));
        harness.observe(userMessage("Fix the bug"), completed);
        yield* Effect.promise(() => harness.until(() => harness.requests.length === 1));

        yield* TestClock.adjust("14999 millis");
        expect(interrupted).toBe(false);

        yield* TestClock.adjust("1 millis");
        yield* Effect.promise(() => harness.until(() => interrupted));
        expect(harness.current()).toBeNull();
        expect(harness.logs).toEqual([]);

        harness.observe(userMessage("Next step"), completed);
        yield* Effect.promise(() => harness.until(() => harness.current() === "Run the tests"));
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(harness.requests).toEqual([ref, ref]);
  });
});
