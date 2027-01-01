import { expect, test } from "bun:test";
import {
  type MachineAlert,
  type MachineResources,
  type NotificationOccurrence,
  type NotificationStreamFrame,
  notificationOccurrenceSchema,
  RUNNER_RESOURCES_CAPABILITY,
} from "@openducktor/contracts";
import { GIGABYTE } from "@openducktor/core";
import { Effect, Fiber, type Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { type HostError, HostOperationError } from "../../effect/host-errors";
import { selectedRunner, type RunnerConnection } from "../../ports/runner-registry-port";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { createTestRunnerConnection } from "../../test-support/test-runner";
import { createNotificationStream } from "./notification-stream";
import { createRunnerResourceObserver } from "./runner-resource-observer";

const memory = (startedAtMs: number | null): MachineAlert => ({
  kind: "memory",
  startedAtMs,
  freeBytes: GIGABYTE,
});
const disk = (id: string, startedAtMs: number | null): MachineAlert => ({
  kind: "disk",
  disk: { id, name: id },
  startedAtMs,
  freeBytes: 4 * GIGABYTE,
});
const resources = (alerts: MachineAlert[]): MachineResources => ({
  cpu: { status: "ok", value: { usedPercent: 1 } },
  memory: { status: "ok", value: { usedBytes: 1, totalBytes: 2 } },
  memoryAlerts: { status: "available" },
  wsl: false,
  disks: [],
  unreadLists: [],
  alerts,
});

const harness = (openWorkspaceIds: string[], checkouts = ["first", "second"]) =>
  Effect.gen(function* () {
    const runners = createTestRunnerRegistry(
      [
        { workspaceId: "second", runnerId: TEST_RUNNER_ID },
        { workspaceId: "first", runnerId: TEST_RUNNER_ID },
      ],
      undefined,
      () => ({ displayName: "Tower" }),
    );
    let connected: RunnerConnection | undefined;
    const connect = Effect.suspend(() => {
      const connection = {
        ...createTestRunnerConnection(TEST_RUNNER_ID),
        capabilities: [RUNNER_RESOURCES_CAPABILITY],
      };
      connected = connection;
      return runners
        .attach(connection, { appVersion: "1.0.0", platform: "linux" })
        .pipe(Effect.andThen(runners.setStatus(connection, "online")));
    });
    yield* connect;
    const stream = createNotificationStream();
    const sent: NotificationOccurrence[] = [];
    const health: Extract<NotificationStreamFrame, { type: "health" }>["health"][] = [];
    let reads = 0;
    let checkoutDelayMs = 0;
    let answer: Effect.Effect<MachineResources, HostError> = Effect.succeed(resources([]));
    const observer = createRunnerResourceObserver({
      registry: runners.registry,
      stream,
      machines: {
        resources: () =>
          Effect.suspend(() => {
            reads += 1;
            return answer;
          }),
        checkouts: () =>
          selectedRunner.pipe(Effect.as(new Set(checkouts)), Effect.delay(checkoutDelayMs)),
      },
      openWorkspaces: () =>
        openWorkspaceIds.map((workspaceId) => ({ workspaceId, workspaceName: workspaceId })),
      select: (occurrence) =>
        Effect.sync(() => sent.push(notificationOccurrenceSchema.parse(occurrence))),
    });
    const openApp = Effect.forkChild(
      stream.subscribe({ cursor: null }).pipe(
        Stream.runForEach((frame) =>
          Effect.sync(() => {
            if (frame.type === "health") health.push(frame.health);
          }),
        ),
      ),
    ).pipe(Effect.tap(() => Effect.yieldNow));
    yield* observer.start();
    yield* Effect.addFinalizer(() => observer.dispose());
    /** Sets the answer of the next read, and runs that read. */
    const pass = (next: typeof answer) =>
      Effect.suspend(() => {
        answer = next;
        return TestClock.adjust(10_000);
      });
    const delayCheckouts = (ms: number) => {
      checkoutDelayMs = ms;
    };
    const disconnect = Effect.suspend(() => runners.detached(connected!));
    return { connect, disconnect, openApp, pass, sent, health, reads: () => reads, delayCheckouts };
  });

const run = <A, E>(work: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(work.pipe(Effect.scoped, Effect.provide(TestClock.layer())));

test("sends one notification when a problem starts, with the first open workspace of the runner", () =>
  run(
    Effect.gen(function* () {
      const { openApp, pass, sent } = yield* harness(["unlinked", "first", "second"]);
      yield* openApp;
      yield* pass(Effect.succeed(resources([disk("WSL", 5)])));
      expect(sent).toEqual([]);
      yield* pass(Effect.succeed(resources([disk("WSL", 5), memory(20)])));
      yield* pass(Effect.succeed(resources([disk("WSL", 5), memory(20)])));
      expect(sent).toEqual([
        {
          occurrenceId: `runner.resources_low:${TEST_RUNNER_ID}:memory:20`,
          kind: "runner.resources_low",
          workspaceId: "first",
          repositoryLabel: "first",
          copy: {
            title: "Low memory",
            body: "Tower has 1 GB left.",
          },
          status: "Low memory.",
          navigationTarget: { type: "processes" },
        },
      ]);
      // A new episode of an ended problem is a new notification.
      yield* pass(Effect.succeed(resources([])));
      yield* pass(Effect.succeed(resources([disk("WSL", 60)])));
      expect(sent.map(({ occurrenceId }) => occurrenceId)).toEqual([
        `runner.resources_low:${TEST_RUNNER_ID}:memory:20`,
        `runner.resources_low:${TEST_RUNNER_ID}:disk:WSL:60`,
      ]);
    }),
  ));

test("sends nothing for the problems that a reconnected runner already has", () =>
  run(
    Effect.gen(function* () {
      const { connect, openApp, pass, sent } = yield* harness(["first"]);
      yield* openApp;
      yield* pass(Effect.succeed(resources([])));
      yield* connect;
      yield* pass(Effect.succeed(resources([memory(20)])));
      // The first good read of this disk already showed that it is full.
      yield* pass(Effect.succeed(resources([memory(20), disk("net", null)])));
      expect(sent).toEqual([]);
    }),
  ));

test("sends nothing for a runner without a checkout in an open workspace", () =>
  run(
    Effect.gen(function* () {
      const { openApp, pass, sent } = yield* harness(["unlinked"]);
      yield* openApp;
      yield* pass(Effect.succeed(resources([])));
      yield* pass(Effect.succeed(resources([memory(20)])));
      expect(sent).toEqual([]);
    }),
  ));

test("a binding without a checkout on the runner does not count", () =>
  run(
    Effect.gen(function* () {
      const { openApp, pass, sent } = yield* harness(["first", "second"], ["second"]);
      yield* openApp;
      yield* pass(Effect.succeed(resources([])));
      yield* pass(Effect.succeed(resources([memory(20)])));
      expect(sent.map(({ workspaceId }) => workspaceId)).toEqual(["second"]);

      const none = yield* harness(["first", "second"], []);
      yield* none.openApp;
      yield* none.pass(Effect.succeed(resources([])));
      yield* none.pass(Effect.succeed(resources([memory(20)])));
      expect(none.sent).toEqual([]);
    }),
  ));

test("a slow checkout read sends the notification on the next pass", () =>
  run(
    Effect.gen(function* () {
      const { openApp, pass, sent, delayCheckouts } = yield* harness(["first"]);
      yield* openApp;
      yield* pass(Effect.succeed(resources([])));
      delayCheckouts(60_000);
      yield* pass(Effect.succeed(resources([memory(20)])));
      yield* TestClock.adjust(5_000);
      expect(sent).toEqual([]);
      delayCheckouts(0);
      yield* pass(Effect.succeed(resources([memory(20)])));
      expect(sent).toHaveLength(1);
    }),
  ));

test("reads no machine without a connected app, and starts again from a new baseline", () =>
  run(
    Effect.gen(function* () {
      const { openApp, pass, sent, reads } = yield* harness(["first"]);
      yield* pass(Effect.succeed(resources([])));
      expect(reads()).toBe(0);
      const app = yield* openApp;
      yield* pass(Effect.succeed(resources([])));
      expect(reads()).toBe(1);
      yield* Fiber.interrupt(app);
      yield* pass(Effect.succeed(resources([memory(20)])));
      yield* openApp;
      yield* pass(Effect.succeed(resources([memory(20)])));
      expect(reads()).toBe(2);
      expect(sent).toEqual([]);
    }),
  ));

test("a slow read stays silent, and another failure shows once until the next good read", () =>
  run(
    Effect.gen(function* () {
      const { openApp, pass, sent, health } = yield* harness(["first"]);
      yield* openApp;
      yield* pass(Effect.succeed(resources([])));
      yield* pass(Effect.never);
      yield* TestClock.adjust(5_000);
      expect(health).toEqual([]);
      const broken = Effect.fail(
        new HostOperationError({ operation: "test", message: "The module is missing." }),
      );
      yield* pass(broken);
      yield* pass(broken);
      expect(health).toMatchObject([
        { source: "initialization", message: expect.stringContaining("The module is missing.") },
      ]);
      // The failed reads keep the baseline, so the new problem still sends its notification.
      yield* pass(Effect.succeed(resources([memory(20)])));
      expect(health.at(-1)?.message).toBeNull();
      expect(sent).toHaveLength(1);
    }),
  ));

test("a failure ends when its runner goes offline", () =>
  run(
    Effect.gen(function* () {
      const { disconnect, openApp, pass, health } = yield* harness(["first"]);
      yield* openApp;
      const broken = Effect.fail(
        new HostOperationError({ operation: "test", message: "The module is missing." }),
      );
      yield* pass(broken);
      yield* disconnect;
      yield* pass(broken);
      expect(health.map(({ message }) => message !== null)).toEqual([true, false]);
    }),
  ));
