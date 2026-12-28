import { expect, test } from "bun:test";
import { Effect, Exit, Fiber } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createClaudePermissionTestSession } from "../claude/claude-agent-sdk-permissions.test-support";
import type { ClaudeSessionContext } from "../claude/claude-agent-sdk-types";
import { createClaudeLiveSessionEventCoordinator } from "./claude-live-session-event-coordinator";
import { createClaudeMessageControls } from "./claude-live-session-message-controls";
import { createClaudeLiveSessionState } from "./claude-live-session-state";

const createRandom = (seed: number) => {
  let state = seed;
  const next = (limit: number): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 0x1_0000_0000) * limit);
  };
  return { next, chance: (percent: number) => next(100) < percent };
};

type Step =
  | { type: "event"; sessionId: string; number: number }
  | {
      type: "begin" | "commit" | "end" | "failed";
      sessionId: string;
      control: number;
      native: boolean;
    }
  | { type: "release" };

const fail = (message: string) => new HostOperationError({ operation: "test.order", message });

/** Runs one random round of events and controls over several sessions, and then a release. */
const runRound = async (seed: number) => {
  const { next, chance } = createRandom(seed);
  const steps: Step[] = [];
  const sent = new Map<string, number[]>();
  const failingEvents = new Set<number>();
  const reportedFailures: string[] = [];
  let eventCount = 0;
  let controlCount = 0;
  const pause = Effect.suspend(() =>
    Effect.forEach(Array.from({ length: next(4) }), () => Effect.yieldNow, { discard: true }),
  );
  const coordinator = createClaudeLiveSessionEventCoordinator({
    runtimeId: "runtime-1",
    acceptsEvent: () => true,
    // An interruption during a delivery is not part of this test.
    processEvent: (session, event) =>
      pause.pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const number = Number(event.timestamp);
            steps.push({ type: "event", sessionId: session.externalSessionId, number });
            return failingEvents.has(number) ? Effect.fail(fail("event failed")) : Effect.void;
          }),
        ),
        Effect.uninterruptible,
      ),
  });
  await Effect.runPromise(coordinator.startForwarding());

  const template = createClaudePermissionTestSession();
  const send = (sessionId: string): void => {
    const number = ++eventCount;
    if (chance(5)) failingEvents.add(number);
    sent.set(sessionId, [...(sent.get(sessionId) ?? []), number]);
    coordinator.enqueueEvent(
      { ...template, externalSessionId: sessionId },
      {
        type: "session_status",
        externalSessionId: chance(30) ? `${sessionId}::claude-subagent::a` : sessionId,
        timestamp: String(number),
        status: { type: "busy", message: null },
      },
    );
  };
  const fibers: Fiber.Fiber<void, unknown>[] = [];
  /** The controls in progress. Only a native control can wait behind a send of its session. */
  const pending = new Map<number, { sessions: string[]; canWaitForClaude: boolean }>();
  /** Native controls that waited for a send. Later native controls can pass them. */
  const passable = new Set<number>();
  const launch = (control: Effect.Effect<void, HostOperationError | Error>, id = 0): void => {
    fibers.push(
      Effect.runFork(
        control.pipe(
          Effect.tapError((error) => Effect.sync(() => void reportedFailures.push(error.message))),
          Effect.ensuring(Effect.sync(() => pending.delete(id))),
        ),
      ),
    );
  };
  /** The sessions with a stream. A send needs one, and its stream can end after the acceptance. */
  const streams = new Map<string, ClaudeSessionContext>();
  let endedStreams = 0;
  const endStream = (sessionId: string): void => {
    endedStreams += 1;
    Effect.runFork(
      Effect.yieldNow.pipe(
        Effect.andThen(pause),
        Effect.andThen(
          Effect.sync(() => {
            streams.delete(sessionId);
            if (!coordinator.isReleased()) send(sessionId);
          }),
        ),
      ),
    );
  };
  /** Sends a message through the message controls of the adapter. */
  const sendMessage = (
    sessionId: string,
    work: Effect.Effect<void, HostOperationError>,
    commit: () => Effect.Effect<void>,
  ) =>
    createClaudeMessageControls({
      runSessionControl: coordinator.runSessionControl,
      requireSessionContext: (id) =>
        Effect.suspend(() => {
          const stream = streams.get(id);
          return stream ? Effect.succeed(stream) : Effect.fail(fail("unknown session"));
        }),
      commit: (_operation, mutation) => commit().pipe(Effect.as(mutation().value)),
      send: () =>
        Effect.sync(() => {
          streams.set(sessionId, { ...template, externalSessionId: sessionId });
        }).pipe(
          Effect.andThen(work),
          Effect.andThen(
            Effect.sync(() => {
              if (chance(50)) endStream(sessionId);
              return {
                type: "user_message" as const,
                externalSessionId: sessionId,
                timestamp: "2026-07-17T10:00:00.000Z",
                messageId: "message",
                message: "Hello",
                parts: [{ kind: "text" as const, text: "Hello" }],
                state: "read" as const,
              };
            }),
          ),
        ),
      state: createClaudeLiveSessionState(),
    })
      .sendUserMessage({
        runnerId: template.input.runnerId,
        workspaceId: template.input.workspaceId,
        runtimeKind: "claude",
        workingDirectory: template.input.workingDirectory,
        externalSessionId: sessionId,
        sessionScope: { kind: "repository", workspaceId: template.input.workspaceId },
        parts: [{ kind: "text", text: "Hello" }],
        delivery: "new_turn",
      })
      .pipe(Effect.asVoid);
  const issue = (sessionId: string, kind = next(6)): void => {
    const control = ++controlCount;
    const native = kind < 3;
    const target = kind === 1 || kind === 2 ? `new-${control}` : sessionId;
    const waits = [...pending.values()].some(
      ({ sessions, canWaitForClaude }) => canWaitForClaude && sessions.includes(sessionId),
    );
    const behind = kind !== 1 && waits;
    if (native && behind) passable.add(control);
    pending.set(control, {
      sessions: native && kind !== 0 ? [target, ...(kind === 2 ? [sessionId] : [])] : [sessionId],
      canWaitForClaude: !native || behind,
    });
    const step = (type: "begin" | "commit" | "end" | "failed") =>
      Effect.sync(() => void steps.push({ type, sessionId: target, control, native }));
    const work = step("begin").pipe(
      Effect.andThen(
        Effect.forEach(
          Array.from({ length: 1 + next(3) }),
          () => pause.pipe(Effect.andThen(Effect.sync(() => void (chance(70) && send(target))))),
          { discard: true },
        ),
      ),
      Effect.andThen(
        Effect.suspend(() => (chance(15) ? Effect.fail(fail("control failed")) : Effect.void)),
      ),
      Effect.onExit((exit) => step(Exit.isSuccess(exit) ? "end" : "failed")),
    );
    const commit = () => step("commit");
    if (kind === 0 && chance(50)) launch(coordinator.runSessionClosure(sessionId, work, commit));
    else if (kind === 0)
      launch(
        coordinator.runNativeControl({ externalSessionId: sessionId }, () => work, commit),
        control,
      );
    else if (native) {
      const fork = kind === 2 ? { forkSourceId: sessionId } : {};
      launch(
        coordinator.runNativeControl(
          { externalSessionId: null, ...fork },
          (onSessionId) =>
            Effect.suspend(() => {
              onSessionId(target);
              // A control can name the new session while it starts.
              if (chance(40)) issue(target, 3 + next(2));
              return work;
            }),
          commit,
        ),
        control,
      );
    } else if (kind === 3)
      launch(
        coordinator.runControlMutation(sessionId, work.pipe(Effect.andThen(commit()))),
        control,
      );
    else if (kind === 4) launch(sendMessage(sessionId, work, commit), control);
    else launch(coordinator.flush(sessionId), control);
  };

  const sessions = ["a", "b", "c"];
  for (let turn = 0; turn < 40; turn++) {
    const sessionId = sessions[next(sessions.length)] ?? "a";
    const victim = fibers[next(fibers.length)];
    if (chance(40)) send(sessionId);
    else if (chance(15) && victim) Effect.runFork(Fiber.interrupt(victim));
    else issue(sessionId);
    await Effect.runPromise(pause);
  }
  const release = Effect.runPromise(
    coordinator.shutdown(Effect.sync(() => void steps.push({ type: "release" }))),
  );
  issue("a");
  issue("b");
  await release;
  for (const fiber of fibers) await Effect.runPromise(Fiber.await(fiber));
  return { steps, sent, failingEvents, reportedFailures, passable, endedStreams };
};

const problemsOf = ({
  steps,
  sent,
  failingEvents,
  reportedFailures,
  passable,
}: Awaited<ReturnType<typeof runRound>>): string[] => {
  const problems: string[] = [];
  for (const [sessionId, numbers] of sent) {
    const delivered = steps.flatMap((step) =>
      step.type === "event" && step.sessionId === sessionId ? [step.number] : [],
    );
    // The release discards the events that still wait, so the delivered ones are the first ones.
    if (delivered.some((number, index) => number !== numbers[index]))
      problems.push(`${sessionId} sent ${numbers} and got ${delivered}`);
  }
  const committed = new Set(
    steps.flatMap((step) => (step.type === "commit" ? [step.control] : [])),
  );
  const open = new Map<string, number>();
  const lastControl = new Map<string, number>();
  let native: number | null = null;
  let lastNative = 0;
  for (const step of steps) {
    if (step.type === "release") {
      if (open.size > 0) problems.push(`release during control ${[...open.values()]}`);
      if (step !== steps.at(-1)) problems.push("something ran after the release");
    } else if (step.type === "event") {
      if (open.has(step.sessionId))
        problems.push(`event ${step.number} inside control ${open.get(step.sessionId)}`);
    } else if (step.type === "begin") {
      if (open.has(step.sessionId))
        problems.push(`${step.control} inside control ${open.get(step.sessionId)}`);
      if (step.native && native !== null) problems.push(`${step.control} beside ${native}`);
      if (step.native && step.control < lastNative && !passable.has(step.control))
        problems.push(`${step.control} is too late`);
      if (step.control < (lastControl.get(step.sessionId) ?? 0))
        problems.push(`${step.control} passed a later control of ${step.sessionId}`);
      if (step.native) native = step.control;
      if (step.native) lastNative = Math.max(lastNative, step.control);
      lastControl.set(step.sessionId, step.control);
      open.set(step.sessionId, step.control);
    } else if (step.type === "end") {
      if (!committed.has(step.control)) problems.push(`${step.control} ended without its commit`);
    } else {
      open.delete(step.sessionId);
      if (native === step.control) native = null;
    }
  }
  const failures = reportedFailures.filter((message) => message === "event failed").length;
  if (failures > failingEvents.size) problems.push("an event failure was reported two times");
  return problems;
};

test("keeps the order of random events, controls, failures, interruptions, and a release", async () => {
  let commits = 0;
  let begun = 0;
  let endedStreams = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const round = await runRound(seed);
    expect({ seed, problems: problemsOf(round) }).toEqual({ seed, problems: [] });
    const { steps } = round;
    endedStreams += round.endedStreams;
    commits += steps.filter(({ type }) => type === "commit").length;
    begun += steps.filter(({ type }) => type === "begin").length;
  }
  // The rounds must reach the interesting states.
  expect(commits).toBeGreaterThan(300);
  expect(begun).toBeGreaterThan(commits);
  expect(endedStreams).toBeGreaterThan(50);
});
