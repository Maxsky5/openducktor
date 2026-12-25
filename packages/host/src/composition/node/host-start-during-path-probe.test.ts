import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type HostRuntimeStatus, hostRuntimeSnapshotSchema } from "@openducktor/contracts";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { createSourceRuntimeDistribution } from "../../adapters/runtimes/runtime-distribution";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { ProcessEnvironmentError } from "../../infrastructure/process/process-environment-error";
import type { CreateProcessEnvironmentInput } from "../../infrastructure/process/process-environment";
import * as userEnvironments from "../../infrastructure/process/user-environment";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import { createBrowserEngineTestDouble } from "../../test-support/browser-engine-test-double";
import { embeddedRunnerId } from "../../test-support/embedded-runner";
import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { createRuntimeStatusWatch } from "../../test-support/runtime-status-watch";
import { createTaskStoreTestDouble } from "../../test-support/task-store-test-double";
import { createTestSignal } from "../../test-support/test-signal";
import { createNodeEffectHostCommandRouter } from "./create-node-effect-host-command-router";
import type { EffectNodeHostCommandRouter } from "./node-host-command-router-types";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const unexpected = (name: string) => () => Effect.die(`${name} is not expected in this test.`);

/** Counts the reads of the user environment by the next host. Each read waits for the probe. */
const watchEnvironmentReads = () => {
  let reads = 0;
  const signal = createTestSignal();
  const { createUserEnvironment } = userEnvironments;
  const spy = spyOn(userEnvironments, "createUserEnvironment").mockImplementation(
    (resolve, scope) => {
      const environment = createUserEnvironment(resolve, scope);
      const recordRead = Effect.sync(() => {
        reads += 1;
        signal.notify();
      });
      return { ...environment, current: Effect.andThen(recordRead, environment.current) };
    },
  );
  /** Waits until the host, its OpenCode start, and each of the `calls` read the environment. */
  const untilCallsRead = (calls: number) =>
    signal.until(() => reads === calls + 2, {
      limitMs: 1_000,
      failure: () => `Expected ${calls + 2} reads of the user environment, and got ${reads}.`,
    });
  return { untilCallsRead, restore: () => spy.mockRestore() };
};

/** Starts a host whose login shell probe waits until the test ends it. OpenCode is enabled. */
const startHost = async (platform: NodeJS.Platform) => {
  const root = await mkdtemp(path.join(tmpdir(), "odt-path-probe-"));
  directories.push(root);
  const configRoot = path.join(root, "config");
  await mkdir(configRoot);
  const config = createDefaultGlobalConfig();
  config.agentRuntimes.opencode = {
    ...config.agentRuntimes.opencode,
    enabled: true,
    executablePath: "opencode",
  };
  await writeFile(path.join(configRoot, "config.json"), JSON.stringify(config));
  const probe = {
    calls: 0,
    interrupted: 0,
    result: Deferred.makeUnsafe<string, ProcessEnvironmentError>(),
  };
  const processEnvironmentInput: CreateProcessEnvironmentInput = {
    baseEnv: { ...process.env, HOME: root, OPENDUCKTOR_CONFIG_DIR: configRoot },
    platform,
    readLoginShellPath: () => {
      probe.calls += 1;
      return Deferred.await(probe.result).pipe(
        Effect.onInterrupt(() => Effect.sync(() => (probe.interrupted += 1))),
      );
    },
    readUserShell: () => process.execPath,
  };
  const runtimeStarts: string[] = [];
  const runtimeStarter: RuntimeStarterPort = {
    startRuntime: (input) =>
      Effect.sync(() => {
        runtimeStarts.push(input.runtimeKind);
        return {
          runtime: {
            kind: input.runtimeKind,
            runtimeId: "opencode-1",
            runtimeRoute: { type: "host_service" as const, identity: "opencode-1" },
            startedAt: "2026-10-03T10:00:00.000Z",
            descriptor: input.descriptor,
          },
          configuredExecutablePath: "opencode",
          effectiveExecutablePath: "/bin/opencode",
          stop: () => Effect.void,
        };
      }),
  };
  const { eventBus, statuses, untilState } = createRuntimeStatusWatch();
  const environmentReads = watchEnvironmentReads();
  const router = await Effect.runPromise(
    createNodeEffectHostCommandRouter({
      configDirScope: "test",
      eventBus,
      lifecycleLogger: { error: () => Effect.void, info: () => Effect.void },
      mcpBridgeDiscoveryMode: "production",
      onBackgroundFailure: () => Effect.void,
      processEnvironmentInput,
      taskEventPublicationReporter: { report: () => Effect.void },
      runtimeDistribution: createSourceRuntimeDistribution(
        path.resolve(import.meta.dir, "../../../../.."),
      ),
      runtimeHealth: {
        readVersion: () => Effect.succeed(null),
        getRuntimeHealth: unexpected("A runtime health probe"),
      },
      runtimeStarter,
      taskStore: createTaskStoreTestDouble({}),
      terminalPty: { start: unexpected("A terminal") },
      processNativeDirectory: "/missing-process-native",
      browserEngine: () => Effect.succeed(createBrowserEngineTestDouble().engine),
    }),
  ).finally(environmentReads.restore);
  await Effect.runPromise(router.initialize());
  return {
    root,
    router,
    probe,
    runtimeStarts,
    runnerId: await embeddedRunnerId(router),
    untilCallsRead: environmentReads.untilCallsRead,
    /** Waits until OpenCode has the state, and gives its status. */
    untilRuntime: (state: HostRuntimeStatus["state"]) =>
      Effect.runPromise(
        Effect.map(untilState(["opencode"], state), () => statuses.get("opencode")),
      ),
  };
};

const readRuntime = async (router: EffectNodeHostCommandRouter, runnerId: string) =>
  hostRuntimeSnapshotSchema
    .parse(await Effect.runPromise(invokeHostCommand(router, "runtime_status", { runnerId })))
    .runtimes.find(({ kind }) => kind === "opencode");

/** Writes a `git` that only the login shell PATH has. It records each start with its PATH. */
const writeUserGit = async (root: string) => {
  const directory = path.join(root, "user-bin");
  const starts = path.join(root, "git-starts");
  await mkdir(directory);
  await writeFile(
    path.join(directory, "git"),
    `#!/bin/sh\nprintf '%s\\n' "$PATH" >> '${starts}'\necho 'git version 2.54.0'\n`,
  );
  await chmod(path.join(directory, "git"), 0o755);
  const readStarts = () =>
    readFile(starts, "utf8").then(
      (text) => text.trim().split("\n"),
      () => [],
    );
  return { directory, readStarts };
};

describe("host start during the login shell probe", () => {
  // The fake `git` is a shell script, and Windows runs no login shell.
  test.skipIf(process.platform === "win32").each(["darwin", "linux"] as const)(
    "serves reads on %s, and each process start waits for the user PATH",
    async (platform) => {
      const host = await startHost(platform);
      const { root, router, probe, runtimeStarts, runnerId } = host;
      const git = await writeUserGit(root);
      try {
        // These reads start no process, so they end while the probe runs.
        await Effect.runPromise(invokeHostCommand(router, "workspace_get_settings_snapshot"));
        await Effect.runPromise(invokeHostCommand(router, "workspace_catalog_get"));
        const gitCheck = Effect.runFork(invokeHostCommand(router, "git_check", { runnerId }));
        const pathCheck = Effect.runFork(
          invokeHostCommand(router, "path_check", { runnerId, force: false }),
        );
        await Effect.runPromise(host.untilCallsRead(2));
        expect([gitCheck.pollUnsafe(), pathCheck.pollUnsafe()]).toEqual([undefined, undefined]);
        expect((await readRuntime(router, runnerId))?.state).toBe("starting");
        expect(runtimeStarts).toEqual([]);
        expect(await git.readStarts()).toEqual([]);

        Deferred.doneUnsafe(probe.result, Exit.succeed(git.directory));

        expect(await Effect.runPromise(Fiber.join(gitCheck))).toMatchObject({
          ok: true,
          executablePath: path.join(git.directory, "git"),
        });
        expect(await Effect.runPromise(Fiber.join(pathCheck))).toEqual({ ok: true, error: null });
        const starts = await git.readStarts();
        expect(starts.length).toBeGreaterThan(0);
        for (const start of starts) expect(start.split(":")[0]).toBe(git.directory);
        await host.untilRuntime("ready");
        expect(runtimeStarts).toEqual(["opencode"]);
        expect(probe.calls).toBe(1);
      } finally {
        await Effect.runPromise(router.dispose());
      }
    },
  );

  test("reports a probe that fails after the host started, and starts no runtime", async () => {
    const host = await startHost("linux");
    const { router, probe, runtimeStarts, runnerId } = host;
    const error = new ProcessEnvironmentError({
      message: "Failed to resolve PATH from interactive login shell /bin/zsh: the probe timed out.",
      reason: "timed_out",
      shell: "/bin/zsh",
    });
    try {
      const pathCheck = Effect.runFork(
        invokeHostCommand(router, "path_check", { runnerId, force: false }),
      );
      await Effect.runPromise(host.untilCallsRead(1));
      Deferred.doneUnsafe(probe.result, Exit.fail(error));

      expect(await Effect.runPromise(Fiber.join(pathCheck))).toEqual({
        ok: false,
        error: error.message,
      });
      const runtime = await host.untilRuntime("error");
      expect(runtime?.failure?.message).toContain(
        `Failed to start opencode runtime because the user PATH is unavailable. ${error.message}`,
      );
      expect(runtimeStarts).toEqual([]);
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  test("a stop during the probe ends the probe and each waiting process start", async () => {
    const host = await startHost("linux");
    const { router, probe, runtimeStarts, runnerId } = host;
    const gitCheck = Effect.runFork(invokeHostCommand(router, "git_check", { runnerId }));
    // A failed wait must not keep the host open.
    await Effect.runPromise(host.untilCallsRead(1)).finally(() =>
      Effect.runPromise(router.dispose()),
    );

    expect(probe).toMatchObject({ calls: 1, interrupted: 1 });
    expect(Exit.isFailure(await Effect.runPromise(Fiber.await(gitCheck)))).toBe(true);
    expect(runtimeStarts).toEqual([]);
  });

  test("Windows starts no login shell", async () => {
    const { router, probe, runtimeStarts, untilRuntime } = await startHost("win32");
    try {
      await untilRuntime("ready");
      expect(runtimeStarts).toEqual(["opencode"]);
      expect(probe.calls).toBe(0);
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });
});
