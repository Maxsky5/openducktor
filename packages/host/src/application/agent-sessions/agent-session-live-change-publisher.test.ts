import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { type HostError, HostOperationError } from "../../effect/host-errors";
import type { SessionMessageQueueStorePort } from "../../ports/session-message-queue-store-port";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import { createLiveChangePublisher } from "./agent-session-live-change-publisher";
import { createAgentSessionExecutionEpisodes } from "./agent-session-execution-episodes";
import { createWorkflowLaunchHold } from "./workflow-launch-hold";
import { createLiveChangeQueueFeed, type LiveChangeQueueFeed } from "./server-message-queue-live";
import {
  createHarness,
  foregroundEnd,
  ref,
  sessionState,
  target,
  turnError,
} from "./test-support/agent-message-delivery-harness";
import { inMemoryQueuePersistence } from "./test-support/in-memory-queue-persistence";

/** The batch of the runner link: the server queues read the changes of one publisher call. */
const inQueueBatch =
  (queueFeed: LiveChangeQueueFeed) =>
  <A, E>(publications: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => queueFeed.openBatch()),
      () => publications,
      () => queueFeed.closeBatch(),
    );

const createPublisherHarness = (write: SessionMessageQueueStorePort["write"]) => {
  const queueFailures: HostError[] = [];
  const harness = createHarness(
    undefined,
    inMemoryQueuePersistence({
      store: {
        ...inMemoryQueuePersistence().store,
        claim: (change) => write(change).pipe(Effect.as(true)),
        attachmentParts: () => Effect.succeed([]),
        write,
        loadAndRecoverAll: () => Effect.succeed([]),
      },
      onBackgroundFailure: (failure) => queueFailures.push(failure),
    }),
  );
  const published: string[] = [];
  const queueFeed = createLiveChangeQueueFeed(harness.service);
  const publish = createLiveChangePublisher({
    workflowLaunchHold: createWorkflowLaunchHold(),
    executionEpisodes: createAgentSessionExecutionEpisodes(),
    projectSnapshot: (snapshot) => snapshot,
    acceptComposerPrediction: () => {},
    batchPublications: inQueueBatch(queueFeed),
    // The server publishes each change of the runner with its message queues.
    publishEnvelopeResult: (envelope) =>
      queueFeed
        .publish(
          envelope,
          Effect.sync(() => {
            published.push(
              envelope.type === "session_upsert" ? envelope.session.title : envelope.type,
            );
          }),
        )
        .pipe(Effect.as(null)),
  });
  return { ...harness, publish, published, queueFailures };
};

const completion = (outcome: "completed" | "failed"): AgentSessionLiveAdapterChange => {
  const envelope = foregroundEnd(outcome);
  if (envelope.type !== "transcript_event" || envelope.event.type !== "session_turn_finished")
    throw new Error("Expected completion.");
  return { type: "transcript_event", event: { ...envelope.event, sessionRef: ref } };
};

const idle = (title: string, sessionRef = ref): AgentSessionLiveAdapterChange => ({
  type: "session_upsert",
  snapshot: { ...sessionState({ activity: "idle" }), ref: sessionRef, title },
});

test("opens no batch when nothing changed", async () => {
  let batches = 0;
  const publish = createLiveChangePublisher({
    workflowLaunchHold: createWorkflowLaunchHold(),
    executionEpisodes: createAgentSessionExecutionEpisodes(),
    projectSnapshot: (snapshot) => snapshot,
    acceptComposerPrediction: () => {},
    batchPublications: (publications) => {
      batches++;
      return publications;
    },
    publishEnvelopeResult: () => Effect.succeed(null),
  });
  await Effect.runPromise(publish([]));
  expect(batches).toBe(0);
  await Effect.runPromise(publish([idle("Changed")]));
  expect(batches).toBe(1);
});

describe("live change publication and queue pauses", () => {
  test("waits for the session reattach after an idle startup snapshot", async () => {
    const h = createHarness(
      undefined,
      inMemoryQueuePersistence({
        store: {
          ...inMemoryQueuePersistence().store,
          claim: () => Effect.succeed(true),
          attachmentParts: () => Effect.succeed([]),
          write: () => Effect.void,
          loadAndRecoverAll: () =>
            Effect.succeed([
              {
                target,
                closed: false,
                entries: [
                  {
                    submissionId: "pending",
                    queuedAt: "2026-10-08T10:00:00.000Z",
                    parts: [{ kind: "text", text: "pending" }],
                    state: "queued",
                    error: null,
                    unknownMessageId: null,
                  },
                ],
                pause: null,
              },
            ]),
        },
        onBackgroundFailure: (failure) => {
          throw failure;
        },
      }),
    );
    await Effect.runPromise(h.service.initialize());
    await Effect.runPromise(
      h.service.observeChanges([
        { type: "session_upsert", session: sessionState({ activity: "idle" }) },
      ]),
    );
    await h.runBackground();
    expect(h.calls).toHaveLength(0);
    expect(h.queueTexts()).toEqual(["pending:queued"]);

    h.service.observeAttached(ref);
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["pending:new_turn"]);
    expect(h.queueTexts()).toEqual([]);
  });

  test("publishes a failed queue write and resumes only when storage is writable", async () => {
    const failure = new HostOperationError({
      operation: "sessionMessageQueue",
      message: "The queue pause could not be saved.",
    });
    let canWrite = true;
    const h = createPublisherHarness(() => (canWrite ? Effect.void : Effect.fail(failure)));
    h.outcomes.push("busy");
    await h.submit("queued");
    h.upsertSession({ activity: "running", foregroundTurnActive: true });
    canWrite = false;

    await Effect.runPromise(h.publish([completion("failed"), idle("After failed turn")]));
    await Effect.runPromise(h.publish([idle("From a later batch")]));
    await h.runBackground();

    expect(h.published).toEqual(["transcript_event", "After failed turn", "From a later batch"]);
    expect(h.queueFailures).toEqual([failure]);
    expect(h.sentTexts()).toEqual(["queued:new_turn"]);
    expect(h.queueTexts()).toEqual(["queued:queued"]);
    expect(h.envelopes.at(-1)).toMatchObject({
      type: "message_queue_updated",
      queue: { pause: { message: expect.stringContaining("could not save the queue") } },
    });

    expect(await h.manage({ kind: "resume" }).catch((cause: unknown) => cause)).toBe(failure);
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["queued:new_turn"]);
    expect(h.pause()).toContain("could not save the queue");

    canWrite = true;
    await h.manage({ kind: "resume" });
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["queued:new_turn", "queued:new_turn"]);
    expect(h.pause()).toBeNull();
  });

  test("offers Resume after the pause write of Stop fails", async () => {
    const failure = new HostOperationError({
      operation: "sessionMessageQueue",
      message: "The stop pause could not be saved.",
    });
    let canWrite = true;
    const h = createPublisherHarness(() => (canWrite ? Effect.void : Effect.fail(failure)));
    h.outcomes.push("busy");
    await h.submit("queued");
    h.upsertSession({ activity: "running", foregroundTurnActive: true });

    canWrite = false;
    const stopped = await Effect.runPromise(Effect.result(h.service.pauseForStop(ref)));
    expect(stopped._tag).toBe("Failure");
    expect(h.pause()).toContain("could not save the queue");
    h.upsertSession({ activity: "idle" });
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["queued:new_turn"]);

    canWrite = true;
    await h.manage({ kind: "resume" });
    await h.runBackground();
    expect(h.sentTexts()).toEqual(["queued:new_turn", "queued:new_turn"]);
  });

  test.each(["sending", "steering"] as const)(
    "keeps delivery blocked and gives restart instructions if saving the %s result fails",
    async (state) => {
      const failure = new HostOperationError({
        operation: "sessionMessageQueue",
        message: "The delivery result could not be saved.",
      });
      const h = createPublisherHarness(({ before, after }) =>
        before.entries[0]?.state === state && after.entries[0]?.state === "queued"
          ? Effect.fail(failure)
          : Effect.void,
      );
      h.outcomes.push(
        "busy",
        new HostOperationError({ operation: "send", message: "The runtime refused the message." }),
      );
      await h.submit("queued");
      h.upsertSession({ activity: "running", foregroundTurnActive: true });

      if (state === "sending") {
        await Effect.runPromise(h.publish([idle("Ready to deliver")]));
      } else {
        const result = await h
          .manage({ kind: "steer", submissionId: "submission-queued" })
          .catch((cause: unknown) => cause);
        expect(result).toBe(failure);
      }
      await h.runBackground();

      expect(h.pause()).toContain("Restart the host");
      const resume = await h.manage({ kind: "resume" }).catch((cause: unknown) => cause);
      expect(resume).toMatchObject({ message: expect.stringContaining("Restart the host") });
      await h.runBackground();
      expect(h.queueTexts()).toEqual([`queued:${state}`]);
      expect(h.calls).toHaveLength(2);
    },
  );

  test("continues live publication when acceptance races removal of the last entry", async () => {
    const settling = Deferred.makeUnsafe<void>();
    const committed = Deferred.makeUnsafe<void>();
    const h = createPublisherHarness(({ before, after }) =>
      before.entries[0]?.state === "sending" && after.entries.length === 0
        ? Deferred.succeed(settling, undefined).pipe(
            Effect.andThen(Deferred.await(committed)),
            Effect.asVoid,
          )
        : Effect.void,
    );
    h.outcomes.push("busy");
    await h.submit("queued");
    h.idle();

    const acceptance: AgentSessionLiveAdapterChange = {
      type: "transcript_event",
      event: {
        type: "user_message",
        sessionRef: ref,
        externalSessionId: ref.externalSessionId,
        submissionId: "submission-queued",
        messageId: "message-queued",
        timestamp: "2026-10-08T10:00:00.000Z",
        message: "queued",
        parts: [],
        state: "read",
      },
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const drain = yield* Effect.forkChild(Effect.promise(h.runBackground));
        yield* Deferred.await(settling);
        const observe = yield* Effect.forkChild(h.publish([acceptance]), {
          startImmediately: true,
        });
        yield* Deferred.succeed(committed, undefined);
        yield* Fiber.join(drain);
        yield* Fiber.join(observe);
        yield* h.publish([idle("From a later batch")]);
      }),
    );

    expect(h.published).toEqual(["transcript_event", "From a later batch"]);
    expect(h.queueFailures).toEqual([]);
    expect(h.sentTexts()).toEqual(["queued:new_turn", "queued:new_turn"]);
    expect(h.service.listQueues(ref)).toEqual([]);
  });

  test("releases another ready queue when clearing a usage-limit pause fails", async () => {
    const failure = new HostOperationError({
      operation: "sessionMessageQueue",
      message: "The usage-limit pause could not be cleared.",
    });
    const h = createPublisherHarness(({ before, after }) =>
      before.pause?.cause === "usage_limit" && after.pause === null
        ? Effect.fail(failure)
        : Effect.void,
    );
    const other = { ...ref, externalSessionId: "session-2" };
    h.outcomes.push("busy", "busy");
    await h.submit("limited");
    const limit = turnError("Session limit reached.");
    if (limit.type !== "transcript_event" || limit.event.type !== "turn_error")
      throw new Error("Expected a turn error.");
    await Effect.runPromise(
      h.publish([
        { type: "transcript_event", event: { ...limit.event, usageLimit: {} } },
        completion("failed"),
      ]),
    );
    await Effect.runPromise(
      h.publish([
        {
          type: "session_upsert",
          snapshot: {
            ...sessionState({ activity: "running", foregroundTurnActive: true }),
            ref: other,
          },
        },
      ]),
    );
    await Effect.runPromise(
      h.service.submit({
        ...target,
        ...other,
        submissionId: "other",
        mode: "default",
        parts: [{ kind: "text", text: "other" }],
      }),
    );

    await Effect.runPromise(h.publish([completion("completed"), idle("Other session", other)]));
    await h.runBackground();

    expect(h.queueFailures).toEqual([failure]);
    expect(h.sentTexts()).toEqual(["limited:new_turn", "other:new_turn", "other:new_turn"]);
    expect(h.queueTexts()).toEqual(["limited:queued"]);
  });

  test.each(["failed", "interrupted"] as const)(
    "retains the %s outcome when its publication fails before foreground readiness",
    async (outcome) => {
      const harness = createHarness();
      harness.outcomes.push("busy");
      await harness.submit("queued");
      harness.upsertSession({ activity: "running", foregroundTurnActive: true });
      const publicationFailure = new HostOperationError({
        operation: "test.publish",
        message: "Completion publication failed.",
      });
      const queueFeed = createLiveChangeQueueFeed(harness.service);
      const publish = createLiveChangePublisher({
        workflowLaunchHold: createWorkflowLaunchHold(),
        executionEpisodes: createAgentSessionExecutionEpisodes(),
        projectSnapshot: (snapshot) => snapshot,
        acceptComposerPrediction: () => {},
        batchPublications: inQueueBatch(queueFeed),
        publishEnvelopeResult: (envelope) =>
          queueFeed
            .publish(
              envelope,
              envelope.type === "transcript_event" ? Effect.fail(publicationFailure) : Effect.void,
            )
            .pipe(Effect.as(null)),
      });
      const completion = foregroundEnd(outcome);
      if (completion.type !== "transcript_event") throw new Error("Expected completion.");
      const failure = await Effect.runPromise(
        publish([{ type: "transcript_event", event: completion.event }]),
      ).catch((cause: unknown) => cause);
      expect(failure).toBe(publicationFailure);

      await Effect.runPromise(
        publish([
          {
            type: "session_upsert",
            snapshot: sessionState({ activity: "running", foregroundTurnActive: false }),
          },
        ]),
      );
      await harness.runBackground();
      expect(harness.sentTexts()).toEqual(["queued:new_turn"]);
      expect(harness.queueTexts()).toEqual(["queued:queued"]);
      expect(harness.pause()).toContain(
        outcome === "failed" ? "turn failed" : "stopped before it finished",
      );
    },
  );
});
