import { runnerFailure } from "../runners/runner-failure";
import type { RecoveredQueue } from "../../ports/session-message-queue-store-port";
import { createLiveChangeQueueFeed } from "./server-message-queue-live";
import { describe, expect, spyOn, test } from "bun:test";
import { agentSessionRefKey } from "@openducktor/core";
import { SessionOperationError } from "../../ports/session-operation-error";
import * as outcomes from "./agent-message-send-outcome";
import { observeSessionConfirmation } from "./session-operation-confirmation";
import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { QueuePersistenceDependencies } from "./agent-message-queue-persistence";
import { inMemoryQueuePersistence } from "./test-support/in-memory-queue-persistence";
import {
  acceptedThenFailed,
  createHarness,
  type DeliveryHarness,
  failureOf,
  foregroundEnd,
  ref,
  scope,
  sessionState,
  target,
  turnEnd,
  turnError,
} from "./test-support/agent-message-delivery-harness";

type ReleaseCheck = Effect.Success<ReturnType<QueuePersistenceDependencies["checkRelease"]>>;

/** Holds the waiting queue as a lost link does, then attaches its idle session again. */
const reattach = (h: DeliveryHarness) => {
  h.service.holdRunner(ref.runnerId);
  h.service.observeAttached(ref);
};

describe("agent message delivery: submit and drain", () => {
  test("a removed runner takes its queue without a call to its machine", async () => {
    const h = createHarness();
    h.outcomes.push("busy");
    await h.submit("later");
    h.service.evictRunner(crypto.randomUUID());
    expect(h.queueTexts()).toEqual(["later:queued"]);
    h.service.evictRunner(ref.runnerId);
    expect(h.service.listQueues(scope)).toEqual([]);
    expect(h.envelopes.at(-1)).toMatchObject({
      type: "message_queue_updated",
      queue: { target: { runnerId: ref.runnerId }, entries: [], pause: null },
    });
    await h.runBackground();
    h.idle();
    expect(h.sentTexts()).toEqual(["later:new_turn"]);
  });

  test.each(["success", "refusal"] as const)(
    "keeps pending feedback out of snapshots and holds its place until a task write returns %s",
    async (outcome) => {
      const h = createHarness();
      h.upsertSession({ activity: "running" });
      const entered = Effect.runSync(Deferred.make<void>());
      const release = Effect.runSync(Deferred.make<void>());
      const refusal = new HostOperationError({ operation: "test", message: "Event refused." });
      const workflowTarget = {
        ...target,
        sessionScope: {
          kind: "workflow" as const,
          workspaceId: target.sessionScope.workspaceId,
          taskId: "task-1",
          role: "build",
        },
      };
      const feedback = h.service.submit(
        {
          ...workflowTarget,
          submissionId: "feedback",
          mode: "default",
          parts: [{ kind: "text", text: "feedback" }],
        },
        undefined,
        (_entry, commit) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
            if (outcome === "refusal") return yield* refusal;
            commit();
          }),
      );

      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const submission = yield* Effect.forkChild(Effect.result(feedback));
          try {
            yield* Deferred.await(entered);
            expect(h.queueTexts()).toEqual([]);
            expect(h.sentTexts()).toEqual([]);
          } finally {
            yield* Deferred.succeed(release, undefined);
          }
          return yield* Fiber.join(submission);
        }),
      );

      h.outcomes.push("busy");
      await Effect.runPromise(
        h.service.submit({
          ...workflowTarget,
          submissionId: "later",
          mode: "default",
          parts: [{ kind: "text", text: "later" }],
        }),
      );
      h.calls.length = 0;
      h.idle();
      expect(result._tag).toBe(outcome === "success" ? "Success" : "Failure");
      expect(h.queueTexts()).toEqual(
        outcome === "success" ? ["feedback:queued", "later:queued"] : ["later:queued"],
      );
      await h.runBackground();
      expect(h.sentTexts()).toEqual([
        outcome === "success" ? "feedback:new_turn" : "later:new_turn",
      ]);
    },
  );

  test("drains after an automatic foreground turn while background work stays running", async () => {
    const h = createHarness();
    h.upsertSession({ activity: "running", foregroundTurnActive: true });
    h.outcomes.push("busy", "busy");
    await h.submit("first");
    await h.submit("second");

    Effect.runSync(h.service.observeChanges([foregroundEnd()]));
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["first:new_turn"]);

    h.upsertSession({ activity: "running", foregroundTurnActive: false });
    await h.runBackground();
    expect(h.queueTexts()).toEqual(["first:queued", "second:queued"]);
    expect(h.pause()).toBeNull();

    h.upsertSession({ activity: "running", foregroundTurnActive: true });
    Effect.runSync(h.service.observeChanges([foregroundEnd()]));
    h.upsertSession({ activity: "running", foregroundTurnActive: false });
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["first:new_turn", "first:new_turn", "first:new_turn"]);
    expect(h.queueTexts()).toEqual(["second:queued"]);
  });

  test("waits for available foreground state and blocking input before queue delivery", async () => {
    const h = createHarness();
    h.outcomes.push("busy");
    await h.submit("first");
    h.upsertSession({
      activity: "running",
      foregroundTurnActive: false,
      statusUnavailableReason: "Claude connection lost. Reconnect the session.",
    });
    Effect.runSync(h.service.observeChanges([foregroundEnd()]));
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["first:new_turn"]);
    h.upsertSession({ activity: "running", foregroundTurnActive: true });
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["first:new_turn"]);
    h.upsertSession({
      activity: "waiting_for_permission",
      foregroundTurnActive: false,
      // A child owns the request. Its parent carries only the waiting activity.
      blocked: false,
    });
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["first:new_turn"]);
    h.upsertSession({ activity: "running", foregroundTurnActive: false });
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
  });

  test.each(["failed", "interrupted"] as const)(
    "keeps a queue paused after an automatic %s turn and later foreground updates",
    async (outcome) => {
      const h = createHarness();
      h.outcomes.push("busy");
      await h.submit("first");
      h.upsertSession({ activity: "running", foregroundTurnActive: true });
      Effect.runSync(h.service.observeChanges([foregroundEnd(outcome)]));
      h.upsertSession({ activity: "running", foregroundTurnActive: false });
      await h.runBackground();
      expect(h.sentTexts()).toEqual(["first:new_turn"]);
      expect(h.pause()).toContain(
        outcome === "failed" ? "turn failed" : "stopped before it finished",
      );
      await h.manage({ kind: "resume" });
      await h.runBackground();
      expect(h.queueTexts()).toEqual([]);
    },
  );

  test("does not retain an automatic turn failure when no message waits", async () => {
    const h = createHarness();
    Effect.runSync(h.service.observeChanges([foregroundEnd("failed")]));
    h.upsertSession({ activity: "running", foregroundTurnActive: false });
    expect(await h.submit("later")).toMatchObject({ kind: "accepted" });
    expect(h.service.listQueues(scope)).toEqual([]);
  });

  test("starts a turn at once when the session is idle and has no queue", async () => {
    const harness = createHarness();

    const result = await harness.submit("first");

    expect(result).toMatchObject({ kind: "accepted", acceptedMessage: { message: "first" } });
    expect(harness.calls).toEqual([
      {
        input: expect.objectContaining({ ...scope, delivery: "new_turn" }),
      },
    ]);
    expect(harness.service.listQueues(scope)).toEqual([]);
    expect(harness.envelopes).toEqual([]);
  });

  test.each(["default", "steer"] as const)(
    "accepts a live receipt after an unknown %s outcome and keeps the queue usable",
    async (mode) => {
      const h = createHarness();
      if (mode === "steer") h.upsertSession({ activity: "running", foregroundTurnActive: true });
      const submissionId = "submission-first";
      const failure = new SessionOperationError(
        { ref, kind: "submission", submissionId, pending: true, nativeOutcome: "uncertain" },
        new Error("Native response lost"),
      );
      h.outcomes.push(failure);
      const sendOutcome = outcomes.sendOutcome;
      const classify = spyOn(outcomes, "sendOutcome").mockImplementationOnce((send) =>
        sendOutcome(send).pipe(
          Effect.map((result) => {
            expect(result.kind).toBe("unknown");
            const receipt = h.userMessage("message-first", submissionId);
            observeSessionConfirmation(
              new Map([[agentSessionRefKey(ref), { active: failure }]]),
              receipt,
            );
            return result;
          }),
        ),
      );
      try {
        const error = await failureOf(h.submit("first", mode));
        expect(h.queueTexts()).toEqual([]);
        expect(error).toMatchObject({
          failure: { acceptedMessage: { messageId: "message-first" } },
        });
      } finally {
        classify.mockRestore();
      }
      h.idle();
      expect(await h.submit("second")).toMatchObject({ kind: "accepted" });
    },
  );

  test("queues a message that the runtime refuses because a turn runs", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");

    const result = await harness.submit("first");

    expect(result).toMatchObject({
      kind: "queued",
      queue: { target, entries: [{ submissionId: "submission-first", state: "queued" }] },
    });
    expect(harness.queueTexts()).toEqual(["first:queued"]);
    expect(harness.envelopes.map((envelope) => envelope.type)).toEqual(["message_queue_updated"]);
  });

  test("adds later messages behind the queue without sending them", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");

    const result = await harness.submit("second");

    expect(result.kind).toBe("queued");
    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.queueTexts()).toEqual(["first:queued", "second:queued"]);
  });

  test("sends one queued message for each completed turn in order", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    await harness.submit("second");

    harness.idle();
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(harness.calls[1]?.input).not.toHaveProperty("model");
    expect(harness.queueTexts()).toEqual(["second:queued"]);

    harness.idle();
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn", "second:new_turn"]);
    expect(harness.service.listQueues(scope)).toEqual([]);
  });

  test("delivers the next message at once after a command that ends no turn", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    await harness.submitGoal("pause");
    await harness.submit("second");

    harness.idle();
    await harness.runBackground();
    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);

    harness.outcomes.push("command_without_turn");
    harness.idle();
    await harness.runBackground();

    // The command ends no turn, so its acceptance releases "second" without a turn end.
    expect(harness.sentTexts()).toEqual([
      "first:new_turn",
      "first:new_turn",
      "/goal:new_turn",
      "second:new_turn",
    ]);
    expect(harness.service.listQueues(scope)).toEqual([]);
  });

  test("holds messages while a goal drives the work, but applies a goal command at once", async () => {
    const harness = createHarness();
    const goal = { objective: "Ship", status: "active" } as const;
    harness.upsertSession({ activity: "running", foregroundTurnActive: true, goal });
    await harness.submit("first");
    // Between goal turns, the runtime starts the next goal turn by itself.
    harness.upsertSession({ activity: "running", foregroundTurnActive: false, goal });
    await harness.runBackground();
    expect(harness.sentTexts()).toEqual([]);
    expect(harness.queueTexts()).toEqual(["first:queued"]);

    harness.outcomes.push("command_without_turn");
    await harness.submitGoal("clear");
    expect(harness.sentTexts()).toEqual(["/goal:new_turn"]);

    // The goal stops, so the held message goes out.
    harness.upsertSession({ activity: "idle" });
    await harness.runBackground();
    expect(harness.sentTexts()).toEqual(["/goal:new_turn", "first:new_turn"]);
  });

  test("keeps the first message queued while the runtime still reports work", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy", "busy");
    await harness.submit("first");

    harness.idle();
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(harness.queueTexts()).toEqual(["first:queued"]);
    expect(harness.pause()).toBeNull();
  });

  test("tries again when the session becomes idle during a refused delivery", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy", "busy");
    await harness.submit("first");
    harness.setOnSend(() => {
      harness.setOnSend(() => {});
      harness.idle();
    });

    harness.idle();
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn", "first:new_turn"]);
    expect(harness.service.listQueues(scope)).toEqual([]);
  });

  test("delivers the next message when the turn ends while a send still waits for its answer", async () => {
    const harness = createHarness();
    harness.setOnSend(() => {
      harness.setOnSend(() => {});
      // A message queues during the send, then the session reports idle before the send returns.
      void harness.submit("second");
      harness.idle();
    });

    await harness.submit("first");
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "second:new_turn"]);
    expect(harness.service.listQueues(scope)).toEqual([]);
  });

  test("keeps a message paused when the agent stops while its send waits for an answer", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    harness.setOnSend(() => {
      harness.setOnSend(() => {});
      harness.stop();
      harness.idle();
    });

    await harness.submit("first");
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.queueTexts()).toEqual(["first:queued"]);
    expect(harness.pause()).toBe("You stopped the agent.");
  });

  test("forgets a pause that only protected a send that then failed", async () => {
    const harness = createHarness();
    harness.outcomes.push(new HostOperationError({ operation: "test", message: "Offline." }));
    harness.setOnSend(() => {
      harness.setOnSend(() => {});
      harness.stop();
    });

    await failureOf(harness.submit("first"));

    expect(harness.service.listQueues(scope)).toEqual([]);
  });

  test.each([
    {
      turn: "a turn error, even with a completed turn in the same batch",
      changes: [turnError("Model overloaded."), turnEnd("completed")],
      pause: "The agent stopped with an error: Model overloaded.",
    },
    {
      turn: "an interrupted turn",
      changes: [turnEnd(), turnEnd("interrupted")],
      pause: "The last turn stopped before it finished.",
    },
    {
      turn: "a failed turn",
      changes: [turnEnd("failed")],
      pause: "The last turn failed.",
    },
  ])("pauses the queue after $turn until the user resumes it", async ({ changes, pause }) => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");

    Effect.runSync(harness.service.observeChanges(changes));
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.pause()).toBe(pause);

    await harness.manage({ kind: "resume" });
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(harness.service.listQueues(scope)).toEqual([]);
  });

  test("pauses a waiting queue when the host shuts down during its turn", async () => {
    const h = createHarness();
    h.outcomes.push("busy");
    await h.submit("queued");
    h.upsertSession({ activity: "running", foregroundTurnActive: true });

    await Effect.runPromise(h.service.pauseInterruptedTurns());

    expect(h.pause()).toBe("The last turn stopped before it finished.");
    h.idle();
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["queued:new_turn"]);
    expect(h.queueTexts()).toEqual(["queued:queued"]);
  });

  test.each(["onRunner", "checkRelease", "materialize", "verify", "dispatch"] as const)(
    "holds an unavailable runner during %s without recording a failed delivery or storage write",
    async (step) => {
      const storage = inMemoryQueuePersistence();
      const failures: string[] = [];
      const pending = Deferred.makeUnsafe<void>();
      const resume = Deferred.makeUnsafe<void>();
      const offline = runnerFailure(ref.runnerId, "runner_offline");
      const disconnected = Effect.gen(function* () {
        yield* Deferred.succeed(pending, undefined);
        yield* Deferred.await(resume);
        return yield* offline;
      });
      let available = false;
      const h = createHarness(undefined, {
        ...storage,
        onRunner: (_id, work) => (!available && step === "onRunner" ? disconnected : work),
        checkRelease: () =>
          !available && step === "checkRelease" ? disconnected : Effect.succeed("completed"),
        attachments: {
          ...storage.attachments,
          materialize: (parts) =>
            available || step === "dispatch"
              ? Effect.succeed(parts)
              : step === "materialize"
                ? disconnected
                : Effect.fail(
                    new HostOperationError({ operation: "read", message: "Cannot read file." }),
                  ),
          verify: () => (available ? Effect.succeed([]) : disconnected),
        },
        onBackgroundFailure: (failure) => failures.push(failure.message),
      });
      h.outcomes.push("busy");
      await h.submit("first");
      if (step === "dispatch") {
        h.outcomes.push(offline);
        h.setOnSend(() => {
          if (!available) h.service.holdRunner(ref.runnerId);
        });
      }
      // Only a recovered queue checks its last turn.
      if (step === "checkRelease") reattach(h);
      else h.idle();
      const drain = h.runBackground();
      if (step !== "dispatch") {
        await Effect.runPromise(Deferred.await(pending));
        h.service.holdRunner(ref.runnerId);
        Effect.runSync(Deferred.succeed(resume, undefined));
      }
      await drain;
      expect(h.pause()).toBeNull();
      expect(failures).toEqual([]);
      expect(h.queueTexts()).toEqual(["first:queued"]);
      h.calls.length = 0;
      available = true;
      h.idle();
      await h.runBackground();
      expect(h.sentTexts()).toEqual([]);
      h.service.observeAttached(ref);
      await h.runBackground();
      expect(h.sentTexts()).toEqual(["first:new_turn"]);
      expect(h.queueTexts()).toEqual([]);
    },
  );

  test("pauses a recovered queue with the cause of a failed release check", async () => {
    const failure = new HostOperationError({
      operation: "release",
      message: "Invalid session state.",
    });
    const failures: Error[] = [];
    const h = createHarness(
      undefined,
      inMemoryQueuePersistence({
        checkRelease: () => Effect.fail(failure),
        onBackgroundFailure: (error) => failures.push(error),
      }),
    );
    h.outcomes.push("busy");
    await h.submit("first");
    reattach(h);
    await h.runBackground();
    expect(failures).toEqual([failure]);
    expect(h.pause()).toBe("Invalid session state.");
    expect(h.queueTexts()).toEqual(["first:queued"]);
  });

  test.each([
    ["a second reattachment", "completed", ["not_ready"], reattach, [], ["first:queued"]],
    ["a live completion", "unfinished", [], (h) => h.idle(), ["first:new_turn"], []],
    [
      "the removal of the first message",
      "completed",
      ["completed"],
      (h) => void h.manage({ kind: "remove", submissionId: "submission-first" }),
      ["second:new_turn"],
      [],
    ],
  ] satisfies [
    string,
    ReleaseCheck,
    ReleaseCheck[],
    (h: DeliveryHarness) => void,
    string[],
    string[],
  ][])(
    "reads the current state again when %s arrives during a release check",
    async (_, first, later, change, sent, waiting) => {
      const checking = Deferred.makeUnsafe<void>();
      const answer = Deferred.makeUnsafe<ReleaseCheck>();
      const answers = [Deferred.await(answer), ...later.map((check) => Effect.succeed(check))];
      const h = createHarness(
        undefined,
        inMemoryQueuePersistence({
          checkRelease: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(checking, undefined);
              return yield* answers.shift() ?? Effect.die(new Error("Unexpected release check."));
            }),
        }),
      );
      h.outcomes.push("busy");
      await h.submit("first");
      if (sent[0]?.startsWith("second")) await h.submit("second");
      h.calls.length = 0;
      reattach(h);
      const drain = h.runBackground();
      await Effect.runPromise(Deferred.await(checking));
      change(h);
      Effect.runSync(Deferred.succeed(answer, first));
      await drain;
      await h.runBackground();
      expect(h.sentTexts()).toEqual(sent);
      expect(h.queueTexts()).toEqual(waiting);
      expect(h.pause()).toBeNull();
      expect(answers).toEqual([]);
    },
  );

  test("never resends a queue entry when the runner disconnected after dispatch", async () => {
    const h = createHarness();
    h.outcomes.push("busy", runnerFailure(ref.runnerId, "outcome_unknown"));
    await h.submit("first");
    h.setOnSend(() => h.service.holdRunner(ref.runnerId));
    h.idle();
    await h.runBackground();
    h.service.observeAttached(ref);
    h.idle();
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(h.queueTexts()).toEqual(["first:acceptance_unknown"]);
  });

  test("shows the attachment error when a queued attachment cannot be read", async () => {
    const failures: unknown[] = [];
    const memory = inMemoryQueuePersistence();
    const h = createHarness(
      undefined,
      inMemoryQueuePersistence({
        attachments: {
          ...memory.attachments,
          materialize: () =>
            Effect.fail(
              new HostOperationError({
                operation: "messageQueue.attachments",
                message: "Cannot read queued attachments: plan.pdf.",
              }),
            ),
          verify: () => Effect.succeed([{ id: "plan", name: "plan.pdf" }]),
        },
        onBackgroundFailure: (failure) => failures.push(failure),
      }),
    );
    h.outcomes.push("busy");
    await h.submit("queued");

    h.idle();
    await h.runBackground();

    expect(h.pause()).toBe("Cannot read queued attachments: plan.pdf.");
    expect(failures).toEqual([]);
    expect(h.service.listQueues(scope)[0]?.entries[0]).toMatchObject({
      state: "queued",
      unavailableAttachmentIds: ["plan"],
    });
  });

  test("keeps a stopped session queue paused until the user resumes it", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");

    // The stop names the session by its own copy of the runner and workspace ref.
    harness.stop({ ...scope, ...ref });
    harness.idle();
    await harness.runBackground();
    await harness.submit("second");

    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.pause()).toBe("You stopped the agent.");
    expect(harness.queueTexts()).toEqual(["first:queued", "second:queued"]);
  });

  test.each([
    ["Runtime is not ready.", "Runtime is not ready."],
    ["   ", "The queued message could not be delivered."],
  ])("keeps a failed queued message in place with its cause (%j)", async (message, detail) => {
    const harness = createHarness();
    harness.outcomes.push("busy", new HostOperationError({ operation: "test", message }));
    await harness.submit("first");
    await harness.submit("second");

    harness.idle();
    await harness.runBackground();

    expect(harness.service.listQueues(scope)[0]?.entries[0]).toMatchObject({
      submissionId: "submission-first",
      state: "queued",
      error: detail,
    });
    expect(harness.pause()).toBe(detail);
    expect(harness.queueTexts()).toEqual(["first:queued", "second:queued"]);
  });

  test("removes a queued message that the agent received before a later update failed", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    await harness.submit("second");
    harness.outcomes.push(acceptedThenFailed("first", "new_turn"));

    harness.idle();
    await harness.runBackground();

    expect(harness.queueTexts()).toEqual(["second:queued"]);
    expect(harness.pause()).toContain("The agent received the message, but a later update failed");
  });

  test("pauses later messages when a direct send reached the agent before a later failure", async () => {
    const harness = createHarness();
    harness.outcomes.push(acceptedThenFailed("now", "new_turn"));
    let later: Promise<unknown> | null = null;
    harness.setOnSend(() => {
      harness.setOnSend(() => {});
      later = harness.submit("later");
    });

    await failureOf(harness.submit("now"));
    await later;
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["now:new_turn"]);
    expect(harness.queueTexts()).toEqual(["later:queued"]);
    expect(harness.pause()).toContain("The agent received the message, but a later update failed");
  });

  test("puts a refused in-flight message ahead of messages queued meanwhile", async () => {
    const harness = createHarness();
    let second: Promise<unknown> | null = null;
    harness.outcomes.push("busy");
    harness.setOnSend(() => {
      harness.setOnSend(() => {});
      second = harness.submit("second");
    });

    await harness.submit("first");
    await second;

    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.queueTexts()).toEqual(["first:queued", "second:queued"]);
  });

  test("returns a failed immediate send to the caller and forgets the empty queue", async () => {
    const harness = createHarness();
    harness.outcomes.push(new HostOperationError({ operation: "test", message: "Offline." }));

    const failure = await failureOf(harness.submit("first"));

    expect(failure).toMatchObject({ message: "Offline." });
    expect(harness.service.listQueues(scope)).toEqual([]);
    expect(harness.envelopes).toEqual([]);
  });

  test.each<[string, AgentSessionLiveEnvelope]>([
    ["a removal", { type: "session_removed", ref }],
    // A workspace snapshot lists every live session, so it also reports a lost session.
    [
      "a workspace snapshot without it",
      { type: "snapshot", ...scope, messageQueues: [], sessions: [] },
    ],
  ])("pauses a queue whose session left the runtime, reported by %s", async (_, change) => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    harness.upsertSession({ activity: "running" });

    Effect.runSync(harness.service.observeChanges([change]));

    expect(harness.pause()).toBe("The session is not running. Reopen it, then resume the queue.");

    harness.stop();
    expect(harness.pause()).toBe("The session is not running. Reopen it, then resume the queue.");
  });

  test("orders snapshots with one revision sequence across queue changes", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    await harness.manage({ kind: "remove", submissionId: "submission-first" });
    harness.outcomes.push("busy");
    await harness.submit("again");

    const revisions = harness.envelopes.flatMap((envelope) =>
      envelope.type === "message_queue_updated" ? [envelope.queue.revision] : [],
    );
    // Revisions start at the host start time, so they also grow across host restarts.
    const start = Date.parse("2026-10-08T09:00:00.000Z");
    expect(revisions).toEqual([start + 1, start + 2, start + 3]);
  });

  test("waits for blocking input and delivers after the answer", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    harness.upsertSession({ activity: "waiting_for_permission", blocked: true });

    const steerFailure = await failureOf(
      harness.manage({ kind: "steer", submissionId: "submission-first" }),
    );
    const submitFailure = await failureOf(harness.submit("now", "steer"));
    harness.idle();
    await harness.runBackground();

    expect(steerFailure?.message).toContain("pending request");
    expect(submitFailure?.message).toContain("pending request");
    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.queueTexts()).toEqual(["first:queued"]);
    expect(harness.pause()).toBeNull();

    harness.upsertSession({ activity: "idle" });
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(harness.queueTexts()).toEqual([]);
  });

  test("delivers after the turn that an answer continues", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    harness.upsertSession({ activity: "waiting_for_permission", blocked: true });
    harness.idle();
    await harness.runBackground();

    harness.upsertSession({ activity: "running" });
    await harness.runBackground();
    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.queueTexts()).toEqual(["first:queued"]);

    harness.idle();
    await harness.runBackground();
    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(harness.queueTexts()).toEqual([]);
  });

  test("reads the session activity of a refresh snapshot, so Resume delivers to an idle session", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");
    harness.upsertSession({ activity: "running" });
    harness.stop();
    Effect.runSync(
      harness.service.observeChanges([
        {
          type: "snapshot",
          ...scope,
          messageQueues: [],
          sessions: [sessionState({ activity: "idle" })],
        },
      ]),
    );

    await harness.manage({ kind: "resume" });
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(harness.queueTexts()).toEqual([]);
  });
});

describe("agent message delivery: usage-limit stops", () => {
  const usageLimitError = (messageId: string, resetsAtEpochMs?: number) =>
    turnError("Session limit reached.", {
      messageId,
      usageLimit: resetsAtEpochMs === undefined ? {} : { resetsAtEpochMs },
    });
  const USAGE_LIMIT_PAUSE =
    "The agent reached a usage limit: Session limit reached. The next message waits until the session resumes.";

  test.each(["live", "journal"])(
    "counts the failed turn of one usage stop once with %s first",
    async (first) => {
      let saved: RecoveredQueue | null = null;
      const persistence = inMemoryQueuePersistence();
      persistence.store.read = () => Effect.succeed(saved);
      persistence.store.write = ({ target, after }) =>
        Effect.sync(() => {
          saved = { target, ...after };
        });
      const harness = createHarness(undefined, persistence);
      harness.outcomes.push("busy");
      await harness.submit("next");
      const feed = createLiveChangeQueueFeed({
        observeChanges: (items) => harness.service.observeChanges(items, true),
      });
      const journal = () =>
        Effect.runPromise(
          harness.service.commitFact(
            {
              kind: "turn_ended",
              ref,
              turn: null,
              outcome: "failed",
              completedAtMs: 5,
            },
            Effect.void,
            (write) => write,
          ),
        );
      const live = () => Effect.runPromise(feed.publish(foregroundEnd("failed"), Effect.void));
      feed.openBatch();
      await Effect.runPromise(feed.publish(usageLimitError("limit-1"), Effect.void));
      if (first === "live") await live();
      await journal();
      if (first === "journal") await live();
      await Effect.runPromise(feed.closeBatch());
      expect(harness.pause()).toBe(USAGE_LIMIT_PAUSE);
      await Effect.runPromise(feed.publish(foregroundEnd("completed"), Effect.void));
      await harness.runBackground();
      expect(harness.sentTexts()).toEqual(["next:new_turn", "next:new_turn"]);
    },
  );

  test("a completed turn after the stop releases the queue, also after a late reset", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");

    Effect.runSync(
      harness.service.observeChanges([usageLimitError("limit-1"), foregroundEnd("failed")]),
    );
    Effect.runSync(harness.service.observeChanges([usageLimitError("limit-1", 1_800_000_000_000)]));
    await harness.runBackground();
    expect(harness.pause()).toBe(USAGE_LIMIT_PAUSE);

    Effect.runSync(harness.service.observeChanges([foregroundEnd("completed")]));
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
    expect(harness.service.listQueues(scope)).toEqual([]);
  });

  test("a failed resume keeps the queue paused with the new cause", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");

    Effect.runSync(
      harness.service.observeChanges([usageLimitError("limit-1"), foregroundEnd("failed")]),
    );
    Effect.runSync(harness.service.observeChanges([foregroundEnd("failed")]));
    Effect.runSync(harness.service.observeChanges([foregroundEnd("completed")]));
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.pause()).toBe("The last turn failed.");
  });

  test("a new usage-limit stop keeps the pause until a turn completes", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");

    Effect.runSync(
      harness.service.observeChanges([usageLimitError("limit-1"), foregroundEnd("failed")]),
    );
    Effect.runSync(
      harness.service.observeChanges([usageLimitError("limit-2"), foregroundEnd("failed")]),
    );
    await harness.runBackground();
    expect(harness.pause()).toBe(USAGE_LIMIT_PAUSE);

    Effect.runSync(harness.service.observeChanges([foregroundEnd("completed")]));
    await harness.runBackground();
    expect(harness.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
  });

  test("a stop by the user replaces the usage-limit pause", async () => {
    const harness = createHarness();
    harness.outcomes.push("busy");
    await harness.submit("first");

    Effect.runSync(
      harness.service.observeChanges([usageLimitError("limit-1"), foregroundEnd("failed")]),
    );
    harness.stop();
    Effect.runSync(harness.service.observeChanges([foregroundEnd("completed")]));
    await harness.runBackground();

    expect(harness.sentTexts()).toEqual(["first:new_turn"]);
    expect(harness.pause()).toBe("You stopped the agent.");
  });
});
