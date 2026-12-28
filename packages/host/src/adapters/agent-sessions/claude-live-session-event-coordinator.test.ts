import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createClaudePermissionTestSession } from "../claude/claude-agent-sdk-permissions.test-support";
import type { ClaudeAgentSdkEvent } from "../claude/claude-agent-sdk-types";
import { createClaudeLiveSessionEventCoordinator } from "./claude-live-session-event-coordinator";

const session = createClaudePermissionTestSession();

const statusEvent = (timestamp: string): ClaudeAgentSdkEvent => ({
  type: "session_status",
  externalSessionId: "session-1",
  timestamp,
  status: { type: "busy", message: null },
});

const transcriptRetractionEvent = (timestamp: string): ClaudeAgentSdkEvent => ({
  type: "transcript_retracted",
  externalSessionId: "session-1",
  timestamp,
  messageIds: ["queued-user-1"],
});

describe("Claude live-session event coordinator", () => {
  test("runs control mutations in call order when one arrives right after a release", async () => {
    const coordinator = createClaudeLiveSessionEventCoordinator({
      runtimeId: "runtime-1",
      acceptsEvent: () => true,
      processEvent: () => Effect.void,
    });
    const applied: string[] = [];
    const firstEntered = Deferred.makeUnsafe<void>();
    const releaseFirst = Deferred.makeUnsafe<void>();
    const select = (model: string) =>
      Effect.runFork(
        coordinator.runControlMutation(
          "session-1",
          Effect.sync(() => void applied.push(model)),
        ),
      );
    const first = Effect.runFork(
      coordinator.runControlMutation(
        "session-1",
        Deferred.succeed(firstEntered, undefined).pipe(
          Effect.andThen(Deferred.await(releaseFirst)),
          Effect.andThen(Effect.sync(() => void applied.push("a"))),
        ),
      ),
    );
    await Effect.runPromise(Deferred.await(firstEntered));
    const second = select("b");
    await Effect.runPromise(Deferred.succeed(releaseFirst, undefined));
    await Effect.runPromise(Fiber.join(first));
    const third = select("c");

    await Effect.runPromise(Fiber.join(second));
    await Effect.runPromise(Fiber.join(third));
    expect(applied).toEqual(["a", "b", "c"]);
  });

  test("surfaces a processing failure once without stranding later events", async () => {
    const processedTimestamps: string[] = [];
    const failure = new HostOperationError({
      operation: "test.process-event",
      message: "First event failed",
    });
    const coordinator = createClaudeLiveSessionEventCoordinator({
      runtimeId: "runtime-1",
      acceptsEvent: () => true,
      processEvent: (_session, event) =>
        Effect.suspend(() => {
          processedTimestamps.push(event.timestamp);
          return processedTimestamps.length === 1 ? Effect.fail(failure) : Effect.void;
        }),
    });
    coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:01:00.000Z"));
    coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:02:00.000Z"));

    await expect(Effect.runPromise(coordinator.startForwarding())).rejects.toThrow(
      "First event failed",
    );
    expect(processedTimestamps).toEqual(["2026-07-17T10:01:00.000Z", "2026-07-17T10:02:00.000Z"]);
    await expect(Effect.runPromise(coordinator.flush("session-1"))).resolves.toBeUndefined();
  });

  test("coalesces a live event burst without losing event order", async () => {
    const firstStarted = await Effect.runPromise(Deferred.make<void>());
    const continueFirst = await Effect.runPromise(Deferred.make<void>());
    const processedTimestamps: string[] = [];
    const coordinator = createClaudeLiveSessionEventCoordinator({
      runtimeId: "runtime-1",
      acceptsEvent: () => true,
      processEvent: (_session, event) =>
        Effect.gen(function* () {
          processedTimestamps.push(event.timestamp);
          if (processedTimestamps.length === 1) {
            yield* Deferred.succeed(firstStarted, undefined);
            yield* Deferred.await(continueFirst);
          }
        }),
    });
    await Effect.runPromise(coordinator.startForwarding());

    coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:01:00.000Z"));
    await Effect.runPromise(Deferred.await(firstStarted));
    coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:02:00.000Z"));
    coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:03:00.000Z"));
    await Effect.runPromise(Deferred.succeed(continueFirst, undefined));
    await Effect.runPromise(coordinator.flush("session-1"));

    expect(processedTimestamps).toEqual([
      "2026-07-17T10:01:00.000Z",
      "2026-07-17T10:02:00.000Z",
      "2026-07-17T10:03:00.000Z",
    ]);
  });

  test("forwards transcript retractions and discards other events emitted during shutdown", async () => {
    const started = await Effect.runPromise(Deferred.make<void>());
    const continueProcessing = await Effect.runPromise(Deferred.make<void>());
    const processedTimestamps: string[] = [];
    const coordinator = createClaudeLiveSessionEventCoordinator({
      runtimeId: "runtime-1",
      acceptsEvent: () => true,
      processEvent: (_session, event) =>
        Effect.gen(function* () {
          processedTimestamps.push(event.timestamp);
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(continueProcessing);
        }),
    });
    await Effect.runPromise(coordinator.startForwarding());
    coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:01:00.000Z"));
    await Effect.runPromise(Deferred.await(started));

    const shutdownFiber = Effect.runFork(
      coordinator.shutdown(
        Effect.sync(() => {
          coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:02:00.000Z"));
          coordinator.enqueueEvent(session, transcriptRetractionEvent("2026-07-17T10:03:00.000Z"));
        }),
      ),
    );
    await Effect.runPromise(Deferred.succeed(continueProcessing, undefined));
    await Effect.runPromise(Fiber.join(shutdownFiber));

    expect(processedTimestamps).toEqual(["2026-07-17T10:01:00.000Z", "2026-07-17T10:03:00.000Z"]);
    expect(() =>
      coordinator.enqueueEvent(session, statusEvent("2026-07-17T10:03:00.000Z")),
    ).toThrow("already released");
  });

  test("allows cleanup to be retried after shutdown fails", async () => {
    const failure = new HostOperationError({
      operation: "test.shutdown",
      message: "Cleanup failed.",
    });
    const coordinator = createClaudeLiveSessionEventCoordinator({
      runtimeId: "runtime-1",
      acceptsEvent: () => true,
      processEvent: () => Effect.void,
    });
    await Effect.runPromise(coordinator.startForwarding());

    await expect(Effect.runPromise(coordinator.shutdown(Effect.fail(failure)))).rejects.toThrow(
      "Cleanup failed.",
    );
    expect(coordinator.isReleased()).toBe(false);

    await expect(Effect.runPromise(coordinator.shutdown(Effect.succeed("released")))).resolves.toBe(
      "released",
    );
    expect(coordinator.isReleased()).toBe(true);
  });

  test("rejects a control that reaches it after the runtime is released", async () => {
    const coordinator = createClaudeLiveSessionEventCoordinator({
      runtimeId: "runtime-1",
      acceptsEvent: () => true,
      processEvent: () => Effect.void,
    });
    await Effect.runPromise(coordinator.startForwarding());
    await Effect.runPromise(coordinator.shutdown(Effect.void));
    let nativeStarts = 0;

    await expect(
      Effect.runPromise(
        coordinator.runControlMutation(
          "session-1",
          Effect.sync(() => (nativeStarts += 1)),
        ),
      ),
    ).rejects.toThrow("Claude runtime 'runtime-1' is already released.");
    expect(nativeStarts).toBe(0);
  });

  describe("while a session starts or stops", () => {
    const otherSession = { ...session, externalSessionId: "session-2" };
    const at = (second: number) => `2026-07-17T10:00:0${second}.000Z`;
    const textEvent = (externalSessionId: string, second: number): ClaudeAgentSdkEvent => ({
      ...statusEvent(at(second)),
      externalSessionId,
    });
    /** Lets every fiber that can run reach its next wait. */
    const settle = async () => {
      for (let turn = 0; turn < 10; turn++) await Effect.runPromise(Effect.yieldNow);
    };
    const failure = (message: string) =>
      new HostOperationError({ operation: "test.control", message });

    /** Records what the coordinator does, in order. An event with the time `failing` fails. */
    const createRecorder = async (failing?: string) => {
      const steps: string[] = [];
      const coordinator = createClaudeLiveSessionEventCoordinator({
        runtimeId: "runtime-1",
        acceptsEvent: () => true,
        processEvent: (_session, event) =>
          Effect.suspend(() => {
            steps.push(`${event.externalSessionId} event ${Number(event.timestamp.slice(17, 19))}`);
            return event.timestamp === failing ? Effect.fail(failure("Event failed")) : Effect.void;
          }),
      });
      await Effect.runPromise(coordinator.startForwarding());
      const step = (name: string) => Effect.sync(() => void steps.push(name));
      /** A native start or stop that waits for `release`. */
      const slow = (name: string, release: Deferred.Deferred<void, HostOperationError>) =>
        step(`${name} begins`).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(step(`${name} ends`)),
        );
      return { coordinator, step, steps, slow };
    };
    const gate = () => Deferred.makeUnsafe<void, HostOperationError>();
    const open = (release: Deferred.Deferred<void, HostOperationError>) =>
      Effect.runPromise(Deferred.succeed(release, undefined));

    test("delivers the events of the other sessions and holds those of the resumed one", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const release = gate();
      coordinator.enqueueEvent(session, textEvent("session-1", 1));
      const resume = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: "session-1" },
          () => slow("resume", release),
          () => step("commit"),
        ),
      );
      await settle();
      coordinator.enqueueEvent(session, textEvent("session-1", 2));
      // A subagent event carries the ID of the subagent, but it belongs to the resumed session.
      coordinator.enqueueEvent(session, textEvent("session-1::claude-subagent::a", 3));
      coordinator.enqueueEvent(otherSession, textEvent("session-2", 4));
      await settle();
      expect(steps).toEqual(["session-1 event 1", "resume begins", "session-2 event 4"]);

      await open(release);
      await Effect.runPromise(Fiber.join(resume));
      expect(steps.slice(3)).toEqual([
        "resume ends",
        "commit",
        "session-1 event 2",
        "session-1::claude-subagent::a event 3",
      ]);
    });

    test("holds the events of a new session from the moment that the start names it", async () => {
      const { coordinator, step, steps } = await createRecorder();
      const release = gate();
      const start = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: null },
          (onSessionId) =>
            Effect.sync(() => {
              onSessionId("session-1");
              coordinator.enqueueEvent(session, textEvent("session-1", 1));
            }).pipe(Effect.andThen(Deferred.await(release))),
          () => step("commit"),
        ),
      );
      await settle();
      coordinator.enqueueEvent(otherSession, textEvent("session-2", 2));
      await settle();
      expect(steps).toEqual(["session-2 event 2"]);

      await open(release);
      await Effect.runPromise(Fiber.join(start));
      expect(steps.slice(1)).toEqual(["commit", "session-1 event 1"]);
    });

    test("applies the last events of a stopped session before it removes the session", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const release = gate();
      const stop = Effect.runFork(
        coordinator.runSessionClosure("session-1", slow("stop", release), () => step("removed")),
      );
      await settle();
      coordinator.enqueueEvent(session, textEvent("session-1", 1));
      coordinator.enqueueEvent(session, transcriptRetractionEvent(at(2)));
      coordinator.enqueueEvent(otherSession, textEvent("session-2", 3));
      await settle();
      expect(steps).toEqual(["stop begins", "session-2 event 3"]);

      await open(release);
      await Effect.runPromise(Fiber.join(stop));
      expect(steps.slice(2)).toEqual([
        "stop ends",
        "session-1 event 2",
        "removed",
        "session-1 event 1",
      ]);
    });

    test("keeps the controls of one session in order and does not delay another session", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const release = gate();
      const fork = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: null, forkSourceId: "session-1" },
          () => slow("fork", release),
          () => step("fork commit"),
        ),
      );
      await settle();
      const later = [
        Effect.runFork(
          coordinator.runSessionClosure("session-1", step("stop source"), () => Effect.void),
        ),
        // A reply to a subagent request belongs to the root session.
        Effect.runFork(
          coordinator.runControlMutation("session-1::claude-subagent::a", step("reply")),
        ),
        Effect.runFork(coordinator.flush("session-1").pipe(Effect.andThen(step("flushed")))),
      ];
      await Effect.runPromise(coordinator.runControlMutation("session-2", step("send other")));
      await settle();
      expect(steps).toEqual(["fork begins", "send other"]);

      await open(release);
      for (const fiber of [fork, ...later]) await Effect.runPromise(Fiber.join(fiber));
      expect(steps.slice(2)).toEqual([
        "fork ends",
        "fork commit",
        "stop source",
        "reply",
        "flushed",
      ]);
    });

    test("applies the events of a failed start before its caller gets the error", async () => {
      const { coordinator, step, steps } = await createRecorder();
      const release = gate();
      const start = coordinator.runNativeControl(
        { externalSessionId: "session-1" },
        () => Deferred.await(release),
        () => step("commit"),
      );
      const failed = Effect.runPromise(
        Effect.flip(start).pipe(Effect.tap((error) => step(`caller gets: ${error.message}`))),
      );
      await settle();
      coordinator.enqueueEvent(session, textEvent("session-1", 1));
      await Effect.runPromise(Deferred.fail(release, failure("Start failed")));
      await failed;
      expect(steps).toEqual(["session-1 event 1", "caller gets: Start failed"]);
    });

    test("delivers the events of an interrupted start", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const start = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: "session-1" },
          () => slow("start", gate()),
          () => step("commit"),
        ),
      );
      await settle();
      coordinator.enqueueEvent(session, textEvent("session-1", 1));
      await Effect.runPromise(Fiber.interrupt(start));
      coordinator.enqueueEvent(session, textEvent("session-1", 2));
      await settle();
      expect(steps).toEqual(["start begins", "session-1 event 1", "session-1 event 2"]);
      await Effect.runPromise(coordinator.runControlMutation("session-1", step("next control")));
      expect(steps.at(-1)).toBe("next control");
    });

    test("applies the events that arrived before a control gets the event lane", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const reply = Effect.runFork(
        coordinator.runControlMutation("session-2", slow("reply", gate())),
      );
      await settle();
      const resume = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: "session-1" },
          () => step("resume"),
          () => step("commit"),
        ),
      );
      await settle();
      coordinator.enqueueEvent(session, textEvent("session-1", 1));
      // An interrupted control does not apply the events that arrived during it.
      await Effect.runPromise(Fiber.interrupt(reply));
      await Effect.runPromise(Fiber.join(resume));
      expect(steps).toEqual(["reply begins", "session-1 event 1", "resume", "commit"]);
    });

    test("does not start a session while an earlier event failure is not reported", async () => {
      const { coordinator, step, steps } = await createRecorder(at(1));
      coordinator.enqueueEvent(otherSession, textEvent("session-2", 1));
      const start = () =>
        Effect.runPromise(
          coordinator.runNativeControl(
            { externalSessionId: null },
            () => step("start"),
            () => step("commit"),
          ),
        );
      await expect(start()).rejects.toThrow("Event failed");
      expect(steps).toEqual(["session-2 event 1"]);
      await start();
      expect(steps).toEqual(["session-2 event 1", "start", "commit"]);
    });

    test("releases the runtime after the earlier controls and starts nothing later", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const release = gate();
      const start = (name: string) =>
        coordinator.runNativeControl(
          { externalSessionId: null },
          () => slow(name, release),
          () => step(`${name} commits`),
        );
      const starts = ["first", "second"].map((name) => Effect.runFork(start(name)));
      await settle();
      const shutdown = Effect.runFork(coordinator.shutdown(step("release")));
      await settle();
      const late = [
        Effect.runPromiseExit(start("late start")),
        Effect.runPromiseExit(coordinator.runControlMutation("session-2", step("late send"))),
      ];
      await settle();
      expect(steps).toEqual(["first begins"]);

      await open(release);
      for (const fiber of starts) await Effect.runPromise(Fiber.join(fiber));
      await Effect.runPromise(Fiber.join(shutdown));
      expect(steps.slice(1)).toEqual([
        "first ends",
        "first commits",
        "second begins",
        "second ends",
        "second commits",
        "release",
      ]);
      for (const exit of await Promise.all(late))
        expect(exit).toMatchObject({
          cause: { reasons: [{ error: { message: expect.stringContaining("already released") } }] },
        });
    });

    test("keeps a control of a new session behind its start from the moment of its name", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const release = gate();
      const start = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: null },
          (onSessionId) =>
            Effect.sync(() => onSessionId("session-1")).pipe(
              Effect.andThen(slow("start", release)),
            ),
          () => step("commit"),
        ),
      );
      await settle();
      const later = [
        Effect.runFork(coordinator.runControlMutation("session-1", step("send"))),
        Effect.runFork(
          coordinator.runSessionClosure("session-1", step("stop"), () => step("removed")),
        ),
        Effect.runFork(coordinator.runControlMutation("session-1", step("late send"))),
      ];
      await settle();
      expect(steps).toEqual(["start begins"]);

      await open(release);
      for (const fiber of [start, ...later]) await Effect.runPromise(Fiber.join(fiber));
      expect(steps.slice(1)).toEqual([
        "start ends",
        "commit",
        "send",
        "stop",
        "removed",
        "late send",
      ]);
    });

    test("keeps a send behind an earlier stop that still waits for its turn", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const release = gate();
      const start = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: null },
          () => slow("start", release),
          () => step("commit"),
        ),
      );
      await settle();
      const stop = Effect.runFork(
        coordinator.runSessionClosure("session-1", step("stop"), () => step("removed")),
      );
      const send = Effect.runFork(coordinator.runControlMutation("session-1", step("send")));
      const other = Effect.runFork(coordinator.runControlMutation("session-2", step("other send")));
      await settle();
      expect(steps).toEqual(["start begins", "other send"]);

      await open(release);
      for (const fiber of [start, stop, send, other]) await Effect.runPromise(Fiber.join(fiber));
      expect(steps.slice(2)).toEqual(["start ends", "commit", "stop", "removed", "send"]);
    });

    test("starts nothing for a control that is interrupted before its turn", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const release = gate();
      const sending = Effect.runFork(
        coordinator.runControlMutation("session-2", slow("send", release)),
      );
      await settle();
      const start = (name: string) =>
        Effect.runFork(
          coordinator.runNativeControl(
            { externalSessionId: null },
            () => step(name),
            () => step(`${name} commits`),
          ),
        );
      // The first start waits for the event lane, and the second one waits for the first one.
      const starts = [start("first"), start("second")];
      await settle();
      for (const fiber of starts) await Effect.runPromise(Fiber.interrupt(fiber));
      await open(release);
      await Effect.runPromise(Fiber.join(sending));
      await Effect.runPromise(Fiber.join(start("third")));
      expect(steps).toEqual(["send begins", "send ends", "third", "third commits"]);
    });

    test("commits a finished start when an interruption comes before its commit", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const started = gate();
      const sent = gate();
      const start = Effect.runFork(
        coordinator.runNativeControl(
          { externalSessionId: "session-1" },
          () => slow("start", started),
          () => step("commit"),
        ),
      );
      await settle();
      const send = Effect.runFork(coordinator.runControlMutation("session-2", slow("send", sent)));
      await settle();
      await open(started);
      await settle();
      const interruption = Effect.runPromise(Fiber.interrupt(start));
      await settle();
      expect(steps).toEqual(["start begins", "send begins", "start ends"]);

      await open(sent);
      await interruption;
      await Effect.runPromise(Fiber.join(send));
      expect(steps.slice(3)).toEqual(["send ends", "commit"]);
    });

    test("does not hold a start or another send for a send that waits for Claude", async () => {
      const { coordinator, step, steps, slow } = await createRecorder();
      const confirmed = gate();
      const send = Effect.runFork(
        coordinator.runSessionControl("session-1", slow("send", confirmed), () => step("sent")),
      );
      await settle();
      // The stop waits for the send of its session. A later start must not wait for this stop.
      const stop = Effect.runFork(
        coordinator.runSessionClosure("session-1", step("stop"), () => step("removed")),
      );
      await settle();
      await Effect.runPromise(
        coordinator.runNativeControl(
          { externalSessionId: null },
          () => step("start"),
          () => step("started"),
        ),
      );
      await Effect.runPromise(
        coordinator.runSessionControl("session-2", step("other send"), () => step("other sent")),
      );
      expect(steps).toEqual(["send begins", "start", "started", "other send", "other sent"]);

      await open(confirmed);
      await Effect.runPromise(Fiber.join(send));
      await Effect.runPromise(Fiber.join(stop));
      expect(steps.slice(5)).toEqual(["send ends", "sent", "stop", "removed"]);
    });
  });
});
