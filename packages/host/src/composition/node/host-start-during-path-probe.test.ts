import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { hostRuntimeSnapshotSchema } from "@openducktor/contracts";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { createSourceRuntimeDistribution } from "../../adapters/runtimes/runtime-distribution";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { ProcessEnvironmentError } from "../../infrastructure/process/process-environment-error";
import type { CreateProcessEnvironmentInput } from "../../infrastructure/process/process-environment";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import { createBrowserEngineTestDouble } from "../../test-support/browser-engine-test-double";
import { embeddedRunnerId } from "../../test-support/embedded-runner";
import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { createTaskStoreTestDouble } from "../../test-support/task-store-test-double";
import { createNodeEffectHostCommandRouter } from "./create-node-effect-host-command-router";
import type { EffectNodeHostCommandRouter } from "./node-host-command-router-types";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const unexpected = (name: string) => () => Effect.die(`${name} is not expected in this test.`);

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
  const router = await Effect.runPromise(
    createNodeEffectHostCommandRouter({
      configDirScope: "test",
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
  );
  await Effect.runPromise(router.initialize());
  return { root, router, probe, runtimeStarts, runnerId: await embeddedRunnerId(router) };
};

const readRuntime = async (router: EffectNodeHostCommandRouter, runnerId: string) =>
  hostRuntimeSnapshotSchema
    .parse(await Effect.runPromise(invokeHostCommand(router, "runtime_status", { runnerId })))
    .runtimes.find(({ kind }) => kind === "opencode");

const waitForRuntime = async (
  router: EffectNodeHostCommandRouter,
  runnerId: string,
  state: string,
) => {
  for (;;) {
    const status = await readRuntime(router, runnerId);
    if (status?.state === state) return status;
    await Bun.sleep(5);
  }
};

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
      const { root, router, probe, runtimeStarts, runnerId } = await startHost(platform);
      const git = await writeUserGit(root);
      try {
        // These reads start no process, so they end while the probe runs.
        await Effect.runPromise(invokeHostCommand(router, "workspace_get_settings_snapshot"));
        await Effect.runPromise(invokeHostCommand(router, "workspace_catalog_get"));
        const gitCheck = Effect.runFork(invokeHostCommand(router, "git_check", { runnerId }));
        const pathCheck = Effect.runFork(
          invokeHostCommand(router, "path_check", { runnerId, force: false }),
        );
        await Bun.sleep(50);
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
        await waitForRuntime(router, runnerId, "ready");
        expect(runtimeStarts).toEqual(["opencode"]);
        expect(probe.calls).toBe(1);
      } finally {
        await Effect.runPromise(router.dispose());
      }
    },
  );

  test("reports a probe that fails after the host started, and starts no runtime", async () => {
    const { router, probe, runtimeStarts, runnerId } = await startHost("linux");
    const error = new ProcessEnvironmentError({
      message: "Failed to resolve PATH from interactive login shell /bin/zsh: the probe timed out.",
      reason: "timed_out",
      shell: "/bin/zsh",
    });
    try {
      const pathCheck = Effect.runFork(
        invokeHostCommand(router, "path_check", { runnerId, force: false }),
      );
      Deferred.doneUnsafe(probe.result, Exit.fail(error));

      expect(await Effect.runPromise(Fiber.join(pathCheck))).toEqual({
        ok: false,
        error: error.message,
      });
      const runtime = await waitForRuntime(router, runnerId, "error");
      expect(runtime.failure?.message).toContain(
        `Failed to start opencode runtime because the user PATH is unavailable. ${error.message}`,
      );
      expect(runtimeStarts).toEqual([]);
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  test("a stop during the probe ends the probe and each waiting process start", async () => {
    const { router, probe, runtimeStarts, runnerId } = await startHost("linux");
    const gitCheck = Effect.runFork(invokeHostCommand(router, "git_check", { runnerId }));
    await Bun.sleep(20);

    await Effect.runPromise(router.dispose());

    expect(probe).toMatchObject({ calls: 1, interrupted: 1 });
    expect(Exit.isFailure(await Effect.runPromise(Fiber.await(gitCheck)))).toBe(true);
    expect(runtimeStarts).toEqual([]);
  });

  test("Windows starts no login shell", async () => {
    const { router, probe, runtimeStarts, runnerId } = await startHost("win32");
    try {
      await waitForRuntime(router, runnerId, "ready");
      expect(runtimeStarts).toEqual(["opencode"]);
      expect(probe.calls).toBe(0);
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });
});
