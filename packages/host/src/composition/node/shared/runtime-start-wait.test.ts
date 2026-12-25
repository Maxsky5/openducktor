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
import { createRuntimeQueryReads } from "../../../application/runner-steps/runtimes/runtime-query-reads";
import { createWorktreeBases } from "../../../application/runner-steps/worktrees/worktree-locations";
import { createClientRuntimeQueries } from "../../../application/runtimes/client-runtime-queries";
import {
  createRuntimeAdmissionPort,
  createRuntimeRegistryPort,
} from "../../../application/runtimes/host-runtime-ports";
import { createWorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { HostOperationError, HostResourceError, type HostError } from "../../../effect/host-errors";
import { createUserEnvironment } from "../../../infrastructure/process/user-environment";
import type { UserEnvironmentResolution } from "../../../ports/user-environment-port";
import {
  createTestRuntimeDrivers,
  testRuntimeProfiles,
} from "../../../test-support/runtime-orchestrator-test-support";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { unexpectedRuntimeQueries } from "../../../test-support/runtime-query-test-doubles";
import {
  createFilesystemPortTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../../test-support/service-test-doubles";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";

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
  const starting = Deferred.makeUnsafe<void>();
  const processWork = Deferred.makeUnsafe<void>();
  const readinessCheck = Deferred.makeUnsafe<void>();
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
        yield* Deferred.succeed(starting, undefined);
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
  const runtimeRegistry = createRuntimeRegistryPort(orchestrator);
  const registry: typeof runtimeRegistry = {
    ...runtimeRegistry,
    requireReady: (profileId, options) =>
      Effect.andThen(
        Deferred.succeed(readinessCheck, undefined),
        runtimeRegistry.requireReady(profileId, options),
      ),
  };
  stops.push(() => Effect.runPromise(Effect.asVoid(orchestrator.stopAll())));
  return {
    orchestrator,
    /** Work of a call that starts a process, so it waits for the probe. */
    startProcess: Effect.andThen(Deferred.succeed(processWork, undefined), userEnvironment.current),
    registry,
    admission: createRuntimeAdmissionPort(gate),
    starting: Deferred.await(starting),
    /** Ends when a call reached `startProcess`. */
    processWork: Deferred.await(processWork),
    /** Ends when a call asks for the ready runtime. */
    readinessCheck: Deferred.await(readinessCheck),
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
    await Effect.runPromise(host.readinessCheck);
    host.endProbe(PATH_READY);
    await Effect.runPromise(host.starting);
    await settleFibers();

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
    await Effect.runPromise(host.readinessCheck);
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
    await Effect.runPromise(host.readinessCheck);

    await host.stopProbe();

    const exit = await Effect.runPromise(Fiber.await(launch));
    expect(Exit.isSuccess(exit) && exit.value.status === "completed").toBe(false);
    expect(host.launches.starts).toEqual([]);
  });
});

/** Lets the fibers that can run go as far as they can. Effect runs each step in `setImmediate`. */
const settleFibers = async () => {
  for (let turn = 0; turn < 50; turn += 1)
    await new Promise<void>((resolve) => setImmediate(resolve));
};

/** The runtime reads of the host services in `/repo`. Their Git check waits for the probe. */
const serviceReads = (host: Host, worktreeGates = createWorktreeGates()) =>
  createRuntimeQueryReads({
    readModelPreferences: (_, name) => Effect.succeed({ name }),
    checkouts: {
      read: (workspaceId) =>
        Effect.succeed({ workspaceId, repoPath: "/repo", worktreeBasePath: null }),
    },
    checkoutReads: {
      resolveRepository: (repoPath) => Effect.as(host.startProcess, repoPath),
      requireRuntimeDirectory: () => Effect.void,
    },
    worktreeGates,
    runtimeRegistry: host.registry,
    adapters: {
      findOwnerProfileId: () => Effect.succeed(null),
      resolveForScope: () =>
        Effect.succeed({
          binding: { runtimeId: "runtime", runtimeKind: "codex", runtimeProfileId: "codex" },
          readSnapshot: (ref) => Effect.succeed({ type: "missing", ref }),
          queries: {
            ...unexpectedRuntimeQueries,
            loadRuntimeCatalog: () => Effect.succeed({}),
          },
        }),
    },
    managedWorktrees: {
      filesystem: createFilesystemPortTestDouble({}),
      worktreeBases: createWorktreeBases(createMachinePathsTestDouble()),
      worktreeFiles: createWorktreeFilePortTestDouble({}),
    },
  });

const CODEX = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace",
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  workingDirectory: "/repo",
} as const;

/** The model catalog read of a client command. */
const readCatalog = (host: Host, worktreeGates = createWorktreeGates()) => {
  const { loadRuntimeCatalog } = serviceReads(host, worktreeGates);
  return createClientRuntimeQueries(
    { ...unexpectedRuntimeQueries, loadRuntimeCatalog },
    host.registry,
  ).loadRuntimeCatalog(CODEX);
};

/** Calls whose earlier work starts a process, so that work ends with the probe. */
const callsAfterProcessWork = {
  "a catalog read that checks its repository with Git": (host: Host) =>
    readCatalog(host).pipe(Effect.as("completed")),
  "an Autopilot launch after another process start": (host: Host) =>
    host.launches.service
      .launch({
        ...requestFor("codex"),
        policy: {
          kind: "automatic",
          actionId: "startBuilder",
          startCheck: Effect.as(host.startProcess, { start: true as const }),
        },
      })
      .pipe(Effect.map(({ status }) => status)),
} satisfies Record<string, (host: Host) => Effect.Effect<string, unknown>>;

describe("a call during the probe whose earlier work waits for the probe", () => {
  // SAFETY: the table has only these keys.
  const names = Object.keys(callsAfterProcessWork) as (keyof typeof callsAfterProcessWork)[];
  test.each(names)("%s waits for the runtime start", async (name) => {
    const host = await openHost();
    const call = Effect.runFork<string, unknown>(callsAfterProcessWork[name](host));
    // A client read checks the runtime before its process work, so it waits there for the probe.
    await Effect.runPromise(Effect.raceFirst(host.processWork, host.readinessCheck));
    host.endProbe(PATH_READY);
    await Effect.runPromise(host.starting);
    await Effect.runPromise(host.readinessCheck);
    await settleFibers();
    expect(call.pollUnsafe()).toBeUndefined();

    host.becomeReady();
    expect(await Effect.runPromise(Fiber.join(call))).toBe("completed");
  });
});

/** Calls of the host services. Each of these can run in a lock of its caller. */
const serviceCalls = {
  "an admitted control": (host: Host) => host.admission.admit("codex", Effect.void),
  "a model check of a handoff or a subagent start": (host: Host) =>
    serviceReads(host).loadRuntimeCatalog(CODEX),
  "a history read of a handoff or a side chat with an earlier runtime": (host: Host) =>
    serviceReads(host).loadSessionHistory(
      {
        ...CODEX,
        externalSessionId: "earlier",
        runtimePolicy: {
          kind: "codex",
          policy: {
            sandboxMode: "workspace-write",
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            commandNetworkAccess: false,
            approvalsReviewerApplies: true,
          },
        },
      },
      { kind: "direct" },
    ),
} satisfies Record<string, (host: Host) => Effect.Effect<unknown, unknown>>;

describe("work in a gate during a slow first start", () => {
  // SAFETY: the table has only these keys.
  const names = Object.keys(serviceCalls) as (keyof typeof serviceCalls)[];
  test("a close and a start in the worktree do not wait for a client read of the runtime", async () => {
    const host = await openHost();
    const worktreeGates = createWorktreeGates();
    const read = Effect.runFork(readCatalog(host, worktreeGates));
    host.endProbe(PATH_READY);
    await Effect.runPromise(host.starting);
    await Effect.runPromise(host.readinessCheck);
    await settleFibers();

    // A close, and the start of a session of another runtime, take this gate for the worktree.
    const change = Effect.runFork(
      Effect.scoped(Effect.as(worktreeGates.acquireWorktreeLifecycle(["/repo"]), "changed")),
    );
    await settleFibers();
    expect(change.pollUnsafe()).toEqual(Exit.succeed("changed"));
    expect(read.pollUnsafe()).toBeUndefined();

    host.becomeReady();
    expect(await Effect.runPromise(Fiber.join(read))).toEqual({});
  });

  test.each(names)("%s fails at once, because its caller can hold a lock", async (name) => {
    const host = await openHost();
    host.endProbe(PATH_READY);
    await Effect.runPromise(host.starting);

    const call = Effect.runFork(Effect.flip<unknown, unknown, never>(serviceCalls[name](host)));
    await settleFibers();

    expect(call.pollUnsafe()).toMatchObject({
      value: { message: expect.stringContaining("start") },
    });
  });
});

test("a call during a later lifecycle action of its runtime fails at once", async () => {
  const host = await openHost();
  host.endProbe(PATH_READY);
  host.becomeReady();
  const requireReady = host.registry.requireReady("codex", { waitForFirstStart: true });
  await Effect.runPromise(requireReady);

  const error = await Effect.runPromise(
    host.orchestrator.withSettingsChange(["codex"], () => Effect.flip(requireReady)),
  );

  expect(error).toBeInstanceOf(HostResourceError);
});
