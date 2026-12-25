import { afterEach, describe, expect, test } from "bun:test";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import {
  createRuntimeAdmissionGate,
  createRuntimeOrchestrator,
} from "@openducktor/runtime-orchestration";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import {
  createLaunchHarness,
  requestFor,
} from "../../../application/agent-sessions/test-support/workflow-launch-harness";
import {
  createRuntimeAdmissionPort,
  createRuntimeRegistryPort,
} from "../../../application/runtimes/host-runtime-ports";
import { HostOperationError, type HostError } from "../../../effect/host-errors";
import { createUserEnvironment } from "../../../infrastructure/process/user-environment";
import type { UserEnvironmentResolution } from "../../../ports/user-environment-port";
import {
  createTestRuntimeDrivers,
  testRuntimeProfiles,
} from "../../../test-support/runtime-orchestrator-test-support";
import {
  createRuntimeStartWait,
  guardRuntimeAdmission,
  guardRuntimeRegistry,
} from "./user-path-guards";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const PATH_READY: UserEnvironmentResolution = { environment: { PATH: "/user/bin" }, error: null };
const PATH_ERROR = "The login shell probe timed out.";
const PATH_FAILED: UserEnvironmentResolution = {
  environment: {},
  error: { message: PATH_ERROR, reason: "timed_out", shell: "/bin/zsh" },
};

/** The Codex runtime starts after the probe, and becomes ready when the test opens `started`. */
const openHost = async () => {
  const probe = Deferred.makeUnsafe<UserEnvironmentResolution>();
  const started = Deferred.makeUnsafe<void>();
  const scope = Effect.runSync(Scope.make());
  const userEnvironment = createUserEnvironment(Deferred.await(probe), scope);
  const gate = createRuntimeAdmissionGate();
  const orchestrator = createRuntimeOrchestrator<HostError>({
    drivers: createTestRuntimeDrivers((kind) =>
      Effect.gen(function* () {
        const { error } = yield* userEnvironment.current;
        if (error)
          return yield* new HostOperationError({
            operation: "runtime.start",
            message: error.message,
          });
        yield* Deferred.await(started);
        return {
          runtime: {
            kind,
            runtimeId: "runtime",
            runtimeRoute: { type: "stdio" as const, identity: "runtime" },
            startedAt: "2026-10-03T10:00:00.000Z",
            descriptor: RUNTIME_DESCRIPTORS_BY_KIND[kind],
          },
          configuredExecutablePath: kind,
          effectiveExecutablePath: kind,
          stop: () => Effect.void,
        };
      }),
    ),
    settings: {
      readRuntimeProfiles: () => Effect.succeed(testRuntimeProfiles({ codex: "codex" })),
      listWorkspaces: () => Effect.succeed([]),
    },
    liveSessions: { listAffectedSessions: () => Effect.succeed([]) },
    observer: { statusChanged: () => {}, backgroundFailure: () => {} },
    admission: gate,
  });
  await Effect.runPromise(orchestrator.initialize());
  const wait = createRuntimeStartWait(userEnvironment, orchestrator.awaitLifecycle);
  const registry = guardRuntimeRegistry(createRuntimeRegistryPort(orchestrator), wait);
  const admission = guardRuntimeAdmission(createRuntimeAdmissionPort(gate), wait);
  stops.push(() => Effect.runPromise(Effect.asVoid(orchestrator.stopAll())));
  return {
    registry,
    admission,
    launches: await createLaunchHarness("codex", { beforeReady: registry.requireReady }),
    endProbe: (resolution: UserEnvironmentResolution) =>
      Deferred.doneUnsafe(probe, Effect.succeed(resolution)),
    becomeReady: () => Deferred.doneUnsafe(started, Effect.void),
    stopProbe: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};
type Host = Awaited<ReturnType<typeof openHost>>;

const launchers = {
  user: ({ launches }: Host) => launches.service.launch(requestFor("codex")),
  Autopilot: ({ launches }: Host) =>
    launches.launchAutomatic({
      ...requestFor("codex"),
      policy: { kind: "automatic", actionId: "startBuilder" },
    }),
};

describe.each(["user", "Autopilot"] as const)("a %s launch during the probe", (launcher) => {
  test("waits for the runtime start without the task gate, then succeeds", async () => {
    const host = await openHost();
    const launch = Effect.runFork(launchers[launcher](host));
    await Bun.sleep(20);
    host.endProbe(PATH_READY);
    await Bun.sleep(20);

    expect(launch.pollUnsafe()).toBeUndefined();
    const { lifecycle } = host.launches;
    // The gate fails at once when a launch holds it.
    await Effect.runPromise(
      Effect.scoped(lifecycle.acquireLifecycle("workspace", ["task"], "update")),
    );
    host.becomeReady();

    expect(await Effect.runPromise(Fiber.join(launch))).toMatchObject({ status: "completed" });
  });

  test("gives the PATH error of the runtime when the probe fails", async () => {
    const host = await openHost();
    const launch = Effect.runFork(launchers[launcher](host));
    await Bun.sleep(20);
    host.endProbe(PATH_FAILED);

    const result = await Effect.runPromise(Fiber.join(launch));
    const afterwards = await Effect.runPromise(launchers[launcher](host));

    expect(result).toMatchObject({ status: "failed" });
    expect(JSON.stringify(result.failure)).toContain(PATH_ERROR);
    expect(result.failure).toEqual(afterwards.failure);
  });

  test("ends when the host stops the probe", async () => {
    const host = await openHost();
    const launch = Effect.runFork(launchers[launcher](host));
    await Bun.sleep(20);

    await host.stopProbe();

    const exit = await Effect.runPromise(Fiber.await(launch));
    expect(Exit.isSuccess(exit) && exit.value.status === "completed").toBe(false);
    expect(host.launches.starts).toEqual([]);
  });
});

test("an admitted control waits during the probe, and later calls fail while a runtime starts", async () => {
  const host = await openHost();
  const waiting = Effect.runFork(host.admission.admit("codex", Effect.succeed("admitted")));
  await Bun.sleep(20);
  expect(waiting.pollUnsafe()).toBeUndefined();
  host.endProbe(PATH_READY);
  await Bun.sleep(20);

  const late = await Effect.runPromise(Effect.flip(host.registry.requireReady("codex")));
  const lateControl = await Effect.runPromise(
    Effect.flip(host.admission.admit("codex", Effect.void)),
  );
  expect(late.message).toContain("is starting");
  expect(lateControl.message).toContain("is starting");
  expect(waiting.pollUnsafe()).toBeUndefined();

  host.becomeReady();
  expect(await Effect.runPromise(Fiber.join(waiting))).toBe("admitted");
});
