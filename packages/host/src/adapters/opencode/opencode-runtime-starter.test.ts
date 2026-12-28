import { unexpectedSessionImport } from "../../test-support/session-import-test-doubles";
import { unexpectedTextGeneration } from "../../test-support/text-generation-test-doubles";
import { unexpectedAgentAssets } from "../../test-support/agent-asset-test-doubles";
import { unexpectedRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeInstanceSummary } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../effect/host-errors";
import { terminateProcessTree } from "../../infrastructure/process/process-tree";
import type { AgentSessionLiveAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeStartInput } from "../../ports/runtime-registry-port";
import type { SystemCommandPort } from "../../ports/system-command-port";
import type { ToolDiscoveryId, ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { writeFakeRuntimeCommand } from "../../test-support/fake-runtime-command";
import type { OpenCodeRuntimeConnection } from "@openducktor/adapters-opencode-sdk";
import { createFakeOpenCodeV2 } from "../../test-support/opencode-v2-standalone";
import { createTestRuntimeProfileService } from "../../test-support/runtime-profile-test-support";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createSystemCommandRunner } from "../system/system-command-runner";
import { createToolDiscoveryAdapter } from "../system/tool-discovery";
import type { OpenCodeLiveSessionObserver } from "../agent-sessions/opencode-live-session-adapter";
import { createOpenCodeRuntimeStarter as createEffectOpenCodeRuntimeStarter } from "./opencode-runtime-starter";

type OpenCodeRuntimeStarterInput = Parameters<typeof createEffectOpenCodeRuntimeStarter>[0];
type OpenCodeRuntimeStarterTestInput = Omit<
  OpenCodeRuntimeStarterInput,
  | "liveSessionLifecycle"
  | "prepareLiveSessionAdapter"
  | "runtimeProfileService"
  | "launchDirectory"
  | "toolDiscovery"
  | "onConnectionReady"
  | "onConnectionClosed"
  | "readMcpBridgeUrl"
> &
  Partial<
    Pick<
      OpenCodeRuntimeStarterInput,
      | "liveSessionLifecycle"
      | "prepareLiveSessionAdapter"
      | "runtimeProfileService"
      | "launchDirectory"
      | "toolDiscovery"
      | "onConnectionReady"
      | "onConnectionClosed"
    >
  > & {
    systemCommands?: SystemCommandPort;
  };
type OwnedCleanup = Parameters<RuntimeStartInput["ownCleanup"]>[0];
const startInput = (
  configuredExecutablePath: string,
  onRuntimeExit: (message: string) => void = () => undefined,
  onRuntimeCleanupFailed: (cause: string) => void = () => undefined,
  ownedCleanups: OwnedCleanup[] = [],
): RuntimeStartInput => ({
  runtimeKind: "opencode",
  profile: {
    id: "opencode",
    runtimeKind: "opencode",
    name: "OpenCode",
    enabled: true,
    executablePath: configuredExecutablePath,
    loginFolder: null,
    arguments: [],
    environment: [],
  },
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
  configuredExecutablePath,
  ownCleanup: (cleanup: OwnedCleanup) => {
    ownedCleanups.push(cleanup);
  },
  onRuntimeExit,
  onRuntimeCleanupFailed,
});
/** Runs the latest resource cleanup, as the registry does after a failure. */
const runOwnedCleanup = (ownedCleanups: OwnedCleanup[]) => {
  const cleanup = ownedCleanups.at(-1);
  if (!cleanup) throw new Error("Startup must hand its cleanup to the host.");
  return cleanup;
};
const createOpenCodeRuntimeStarter = (input: OpenCodeRuntimeStarterTestInput) => {
  const {
    launchDirectory,
    liveSessionLifecycle,
    prepareLiveSessionAdapter,
    runtimeProfileService,
    readEnv,
    systemCommands,
    toolDiscovery,
    ...starterInput
  } = input;
  const defaultLifecycle: RuntimeLiveSessionLifecyclePort = {
    registerRuntimeAdapter: () => Effect.void,
    releaseRuntime: () => Effect.succeed([]),
    createRuntimeRegistration: (binding) =>
      new AgentSessionLiveRegistration(binding, (mutation) =>
        Effect.map(mutation, (result) => result.value),
      ),
  };
  const toolDiscoveryInput: Parameters<typeof createToolDiscoveryAdapter>[0] = {
    systemCommands: systemCommands ?? createSystemCommands(),
  };
  if (readEnv !== undefined) {
    toolDiscoveryInput.readEnv = readEnv;
  }
  const effectiveToolDiscovery = toolDiscovery ?? createToolDiscoveryAdapter(toolDiscoveryInput);
  const runtimeStarterInput: Parameters<typeof createEffectOpenCodeRuntimeStarter>[0] = {
    // Fresh fake-runtime wrappers took up to 2,004 ms to become ready on macOS.
    startupTimeoutMs: 4_000,
    onConnectionReady: () => {},
    readMcpBridgeUrl: () => "http://127.0.0.1:4100",
    onConnectionClosed: () => {},
    launchDirectory: launchDirectory ?? tmpdir(),
    toolDiscovery: effectiveToolDiscovery,
    liveSessionLifecycle: liveSessionLifecycle ?? defaultLifecycle,
    runtimeProfileService:
      runtimeProfileService ?? createTestRuntimeProfileService(readEnv ? { readEnv } : undefined),
    prepareLiveSessionAdapter:
      prepareLiveSessionAdapter ??
      ((runtime) =>
        Effect.succeed({
          adapter: createLiveAdapter(runtime),
          startForwarding: () => Effect.void,
          discard: () => Effect.void,
        })),
    ...starterInput,
  };
  if (readEnv !== undefined) {
    runtimeStarterInput.readEnv = readEnv;
  }
  return createEffectOpenCodeRuntimeStarter(runtimeStarterInput);
};
const createSystemCommands = (): SystemCommandPort => ({
  resolveCommandPath(command) {
    return Effect.succeed(command);
  },
  versionCommand() {
    return Effect.succeed("opencode 1.0.0");
  },
  runCommandAllowFailure() {
    return Effect.succeed({ ok: true, stdout: "", stderr: "" });
  },
});

const createFakeToolDiscovery = (
  paths: Partial<Record<ToolDiscoveryId, string>>,
): ToolDiscoveryPort => ({
  discoverTool(toolId) {
    return this.resolveTool(toolId);
  },
  resolveTool(toolId) {
    const path = paths[toolId];
    return path === undefined
      ? Effect.die(new Error(`Missing fake tool path for ${toolId}`))
      : Effect.succeed({
          displayLabel: "Test tool",
          path,
          sourceCategory: "provided_path",
        });
  },
  resolveToolPath(toolId) {
    const path = paths[toolId];
    return path === undefined
      ? Effect.die(new Error(`Missing fake tool path for ${toolId}`))
      : Effect.succeed(path);
  },
  validateToolPath(toolId, executablePath) {
    const expectedPath = paths[toolId];
    return expectedPath === executablePath
      ? Effect.succeed({
          displayLabel: "Saved path",
          path: executablePath,
          sourceCategory: "provided_path",
        })
      : Effect.die(new Error(`Unexpected fake tool path for ${toolId}: ${executablePath}`));
  },
});

const processIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (predicate: () => boolean, timeoutMs = 1_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for condition.");
};

const PROCESS_CLEANUP_TIMEOUT_MS = 3_000;
const PROCESS_START_TIMEOUT_MS = 3_000;

const waitForProcessExit = async (pid: number, timeoutMs: number): Promise<boolean> => {
  try {
    await waitFor(() => !processIsAlive(pid), timeoutMs);
    return true;
  } catch {
    return false;
  }
};

const forceStopProcessTree = (pid: number) =>
  process.platform === "win32"
    ? terminateProcessTree({
        pid,
        label: `test process tree ${pid}`,
        isClosed: () => !processIsAlive(pid),
        waitForExit: (timeoutMs) =>
          Effect.tryPromise({
            try: () => waitForProcessExit(pid, timeoutMs),
            catch: (cause) =>
              new HostOperationError({
                operation: "test.forceStopProcessTree",
                message: cause instanceof Error ? cause.message : String(cause),
                cause,
              }),
          }),
        stopTimeoutMs: 2_000,
      })
    : Effect.tryPromise({
        try: async () => {
          try {
            process.kill(pid, "SIGKILL");
          } catch (cause) {
            if (!(cause instanceof Error && "code" in cause && cause.code === "ESRCH")) {
              throw cause;
            }
          }
          await waitFor(() => !processIsAlive(pid), 2_000);
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.forceStopProcessTree",
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });

const createFakeOpenCode = async (
  root: string,
  options: {
    childPidPath?: string;
    environmentCapturePath?: string;
    silent?: boolean;
    /** A file that the script writes when it runs. */
    startedPath?: string;
  } = {},
): Promise<string> => {
  const scriptPath = join(root, "opencode.mjs");
  await writeFile(
    scriptPath,
    `import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const args = process.argv.slice(2);
if (args[0] !== "serve") {
  console.error("expected serve command");
  process.exit(2);
}
const portFlagIndex = args.indexOf("--port");
if (Number(args[portFlagIndex + 1]) !== 0 || !args.includes("--stdio")) {
  console.error("unexpected port");
  process.exit(2);
}
const startedPath = ${JSON.stringify(options.startedPath ?? null)};
if (startedPath) writeFileSync(startedPath, "");
const childPidPath = ${JSON.stringify(options.childPidPath ?? null)};
const environmentCapturePath = ${JSON.stringify(options.environmentCapturePath ?? null)};
if (environmentCapturePath) {
  writeFileSync(environmentCapturePath + ".tmp", JSON.stringify({
    password: process.env.OPENCODE_SERVER_PASSWORD ?? null,
    username: process.env.OPENCODE_SERVER_USERNAME ?? null,
    configContent: process.env.OPENCODE_CONFIG_CONTENT ?? null,
    odtNames: Object.keys(process.env).filter((name) => name.startsWith("ODT_")).sort(),
    noProxy: [process.env.NO_PROXY, process.env.no_proxy],
    cwd: process.cwd(),
  }));
  renameSync(environmentCapturePath + ".tmp", environmentCapturePath);
}
let child = null;
if (childPidPath) {
  child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
    stdio: "ignore",
  });
  writeFileSync(childPidPath + ".tmp", String(child.pid));
  renameSync(childPidPath + ".tmp", childPidPath);
}
const silent = ${JSON.stringify(options.silent ?? false)};
const server = createServer(async (req, res) => {
  if (req.headers.authorization !== "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_PASSWORD).toString("base64")) { res.writeHead(401); res.end(); return; }
  res.setHeader("content-type", "application/json");
  if (req.url === "/test/exit") {
    res.end("{}");
    setImmediate(stop);
    return;
  }
  res.end(JSON.stringify({ version: "2.0.24", pid: process.pid, urls: [], paths: { tmp: process.cwd() } }));
});
server.listen(0, "127.0.0.1", () => { if (!silent) process.stdout.write(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port }) + "\\n"); });
const keepAlive = setInterval(() => {}, 1000);
const stop = () => {
  clearInterval(keepAlive);
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
// A killed test run cannot stop this process, but it closes stdin. The delay is longer than the
// cleanup timeouts of the tests, so they still prove that the host stops the process tree.
process.stdin.resume();
process.stdin.on("end", () => setTimeout(() => {
  child?.kill();
  stop();
}, 10_000));
`,
  );
  return writeFakeRuntimeCommand(root, "opencode", "opencode.mjs");
};

const crashFakeRuntime = async (connection: OpenCodeRuntimeConnection) => {
  const result = await fetch(new URL("/test/exit", connection.endpoint), {
    headers: {
      Authorization: `Basic ${Buffer.from(`opencode:${connection.authentication.password}`).toString("base64")}`,
    },
  });
  expect(result.ok).toBe(true);
};

const createLiveAdapter = (runtime: RuntimeInstanceSummary): AgentSessionLiveAdapterPort => ({
  queries: unexpectedRuntimeQueries,
  sessionImport: unexpectedSessionImport,
  textGeneration: unexpectedTextGeneration,
  agentAssets: unexpectedAgentAssets(),
  supportsSessionControl: false,
  beginGeneratedImageBatch: () => Effect.die(new Error("Unexpected beginGeneratedImageBatch")),
  releaseGeneratedImageBatch: () => Effect.die(new Error("Unexpected releaseGeneratedImageBatch")),
  describeGeneratedImages: () => Effect.die(new Error("Unexpected describeGeneratedImages")),
  resolveGeneratedImageSource: () => Effect.die(new Error("Unexpected generated image read")),
  binding: new AgentSessionLiveRegistration(
    {
      runtimeId: runtime.runtimeId,
      runtimeKind: runtime.kind,
      runtimeProfileId: runtime.runtimeProfileId ?? runtime.kind,
    },
    (mutation) => Effect.map(mutation, ({ value }) => value),
  ),
  listSnapshots: () => Effect.succeed([]),
  readSnapshot: (ref) => Effect.succeed({ type: "missing", ref }),
  loadContext: () => Effect.succeed(null),
  resolvePendingApproval: () => Effect.die(new Error("unexpected pending approval resolution")),
  replyApproval: () => Effect.void,
  replyQuestion: () => Effect.void,
  releaseRuntime: () => Effect.succeed([]),
});

describe("createOpenCodeRuntimeStarter", () => {
  test("starts one shared OpenCode runtime without workspace binding and stops it", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-starter-"));
    try {
      // Windows locks the working directory of a process until it is fully gone, so the runtime
      // must not run inside the folder that this test deletes.
      const launchDirectory = tmpdir();
      const environmentCapturePath = join(root, "opencode-environment.json");
      const opencodeBinary = await createFakeOpenCode(root, {
        environmentCapturePath,
      });
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        readEnv: () => ({
          // CI sets test switches such as ODT_OS_SECURE_STORE_TESTS. Keep only the ODT names below.
          ...Object.fromEntries(
            Object.entries(process.env).filter(([name]) => !name.startsWith("ODT_")),
          ),
          NO_PROXY: "corp.example",
          no_proxy: undefined,
          OPENCODE_SERVER_PASSWORD: "inherited-password",
          OPENCODE_SERVER_USERNAME: "inherited-username",
          OPENCODE_CONFIG_CONTENT:
            '{ // Native JSONC.\n "logLevel":"WARN", "plugins":["native-plugin", "-removed-native-plugin"],\n}',
          ODT_WORKSPACE_ID: "inherited-workspace",
          ODT_HOST_URL: "http://127.0.0.1:14327",
          ODT_HOST_TOKEN: "inherited-token",
          ODT_FORBID_WORKSPACE_ID_INPUT: "true",
          ODT_ALLOWED_TOOLS: "odt_read_task",
          ODT_RUNTIME_KIND: "claude",
          ODT_RUNTIME_SESSION_ID: "inherited-session",
        }),
        launchDirectory,
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        // The fake child can start slowly while the full suite runs in parallel.
        startupTimeoutMs: 4_000,
        now: () => new Date("2026-05-10T10:00:00.000Z"),
        runtimeId: () => "runtime-1",
      });
      const exits: string[] = [];
      const handle = await Effect.runPromise(
        starter.startRuntime(startInput(opencodeBinary, (message) => exits.push(message))),
      );
      expect(handle.runtime).toEqual({
        kind: "opencode",
        runtimeProfileId: "opencode",
        runtimeId: "runtime-1",
        runtimeRoute: {
          type: "local_http",
          endpoint: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
        },
        startedAt: "2026-05-10T10:00:00.000Z",
        descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
      });
      expect(handle.configuredExecutablePath).toBe(opencodeBinary);
      expect(handle.effectiveExecutablePath).toBe(opencodeBinary);
      const { cwd, ...environment } = JSON.parse(await readFile(environmentCapturePath, "utf8"));
      await Effect.runPromise(handle.stop());
      expect(environment).toEqual({
        password: null,
        username: null,
        configContent: expect.any(String),
        odtNames: [],
        noProxy: ["corp.example,127.0.0.1:4100", "corp.example,127.0.0.1:4100"],
      });
      expect(environment.configContent).toBe(
        '{ // Native JSONC.\n "logLevel":"WARN", "plugins":["native-plugin", "-removed-native-plugin"],\n}',
      );
      expect(environment.configContent).not.toContain("authentication");
      // Compare resolved paths: Windows can report the short 8.3 name, macOS the /private path.
      expect(await realpath(cwd)).toBe(await realpath(launchDirectory));
      expect(await Effect.runPromise(handle.stop())).toBeUndefined();
      expect(exits).toEqual([]);
    } finally {
      await removeTestDirectory(root);
    }
  }, 10_000);

  test("registers the live adapter before forwarding and returning the runtime handle", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-live-order-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      const order: string[] = [];
      const releasedRuntimeIds: string[] = [];
      const lifecycle: RuntimeLiveSessionLifecyclePort = {
        registerRuntimeAdapter: (adapter) =>
          Effect.sync(() => {
            order.push(`register:${adapter.binding.runtimeId}`);
          }),
        releaseRuntime: (runtimeId) =>
          Effect.sync(() => {
            releasedRuntimeIds.push(runtimeId);
            return [];
          }),
        createRuntimeRegistration: (binding) =>
          new AgentSessionLiveRegistration(binding, (mutation) =>
            Effect.map(mutation, (result) => result.value),
          ),
      };
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        liveSessionLifecycle: lifecycle,
        prepareLiveSessionAdapter: (runtime) =>
          Effect.sync(() => {
            order.push(`prepare:${runtime.runtimeId}`);
            return {
              adapter: createLiveAdapter(runtime),
              startForwarding: () =>
                Effect.sync(() => {
                  order.push(`forward:${runtime.runtimeId}`);
                }),
              discard: () => Effect.void,
            };
          }),
        // The fake child can start slowly while the full suite runs in parallel.
        startupTimeoutMs: 4_000,
        // The fake child must start before the test stops its process tree on Windows.
        runtimeId: () => "runtime-live-order",
      });

      const handle = await Effect.runPromise(starter.startRuntime(startInput(opencodeBinary)));
      order.push("returned");
      expect(order).toEqual([
        "prepare:runtime-live-order",
        "register:runtime-live-order",
        "forward:runtime-live-order",
        "returned",
      ]);

      await Effect.runPromise(handle.stop());
      expect(releasedRuntimeIds).toEqual(["runtime-live-order"]);
    } finally {
      await removeTestDirectory(root);
    }
  });

  test("applies the startup deadline to live-session initialization after readiness", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-live-timeout-"));
    const preparing = Promise.withResolvers<void>();
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        prepareLiveSessionAdapter: () =>
          Effect.sync(() => preparing.resolve()).pipe(Effect.andThen(Effect.never)),
        startupTimeoutMs: 1000,
        runtimeId: () => "runtime-live-timeout",
      });

      const ownedCleanups: OwnedCleanup[] = [];
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const startup = yield* Effect.forkChild(
            Effect.result(
              starter.startRuntime(startInput(opencodeBinary, undefined, undefined, ownedCleanups)),
            ),
          );
          return yield* Effect.gen(function* () {
            yield* Effect.promise(() => preparing.promise);
            yield* TestClock.adjust("1 second");
            return yield* Fiber.join(startup);
          }).pipe(Effect.ensuring(Fiber.interrupt(startup)));
        }).pipe(Effect.provide(TestClock.layer())),
      );
      if (result._tag === "Failure") await Effect.runPromise(runOwnedCleanup(ownedCleanups));
      if (result._tag === "Success") {
        await Effect.runPromise(result.success.stop());
      }

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.message).toBe(
          "OpenCode live-session startup timed out. Check the selected executable and restart OpenCode from Diagnostics.",
        );
      }
    } finally {
      await removeTestDirectory(root);
    }
  }, 10_000);

  test("reports an executable that is not OpenCode 2 on the saved path", async () => {
    const fixture = await createFakeOpenCodeV2("malformed");
    const ownedCleanups: OwnedCleanup[] = [];
    try {
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: fixture.executablePath }),
      });

      const failure = await Effect.runPromise(
        Effect.flip(
          starter.startRuntime(
            startInput(fixture.executablePath, undefined, undefined, ownedCleanups),
          ),
        ),
      );

      expect(failure).toMatchObject({
        _tag: "HostValidationError",
        field: "agentRuntimes.opencode.executablePath",
      });
      expect(failure.message).toContain("OpenDucktor needs OpenCode 2 or later.");
    } finally {
      try {
        if (ownedCleanups.length > 0) await Effect.runPromise(runOwnedCleanup(ownedCleanups));
      } finally {
        await fixture.cleanup();
      }
    }
  });

  test("enforces the native readiness deadline and stops the timed-out process tree", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-readiness-timeout-"));
    const acquired = Promise.withResolvers<void>();
    const ownedCleanups: OwnedCleanup[] = [];
    let childPid: number | null = null;
    try {
      const childPidPath = join(root, "child.pid");
      const opencodeBinary = await createFakeOpenCode(root, { silent: true, childPidPath });
      const starter = createOpenCodeRuntimeStarter({
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        startupTimeoutMs: 40,
      });

      try {
        const result = await Effect.runPromise(
          Effect.gen(function* () {
            let completed = false;
            const startup = yield* Effect.forkChild(
              Effect.result(
                starter.startRuntime({
                  ...startInput(opencodeBinary),
                  ownCleanup: (cleanup) => {
                    ownedCleanups.push(cleanup);
                    acquired.resolve();
                  },
                }),
              ).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    completed = true;
                  }),
                ),
              ),
            );
            return yield* Effect.gen(function* () {
              yield* Effect.promise(() => acquired.promise);
              // Wait until the fixture has spawned its descendant before advancing the deadline.
              yield* Effect.promise(() =>
                waitFor(() => existsSync(childPidPath), PROCESS_START_TIMEOUT_MS),
              );
              const pid = Number(yield* Effect.promise(() => readFile(childPidPath, "utf8")));
              expect(pid).toBeGreaterThan(0);
              childPid = pid;
              expect(processIsAlive(pid)).toBe(true);
              yield* TestClock.adjust("39 millis");
              expect(completed).toBe(false);
              yield* TestClock.adjust("1 milli");
              expect(completed).toBe(true);
              return yield* Fiber.join(startup);
            }).pipe(Effect.ensuring(Fiber.interrupt(startup)));
          }).pipe(Effect.provide(TestClock.layer())),
        );
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            message: expect.stringContaining(
              "did not start. It was not ready within 0.04 seconds.",
            ),
          },
        });
      } finally {
        if (ownedCleanups.length > 0) await Effect.runPromise(runOwnedCleanup(ownedCleanups));
      }

      const timedOutPid = childPid;
      if (timedOutPid === null) throw new Error("The fake OpenCode child did not start.");
      await waitFor(() => !processIsAlive(timedOutPid), PROCESS_CLEANUP_TIMEOUT_MS);
    } finally {
      if (childPid !== null && processIsAlive(childPid)) process.kill(childPid, "SIGKILL");
      await removeTestDirectory(root);
    }
  });

  test("releases its live runtime and reports the exit once when the OpenCode process crashes", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-live-close-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      const connected = Promise.withResolvers<OpenCodeRuntimeConnection>();
      const released = Promise.withResolvers<void>();
      const releasedRuntimeIds: string[] = [];
      const lifecycle: RuntimeLiveSessionLifecyclePort = {
        registerRuntimeAdapter: () => Effect.void,
        releaseRuntime: (runtimeId) =>
          Effect.sync(() => {
            releasedRuntimeIds.push(runtimeId);
            released.resolve();
            return [];
          }),
        createRuntimeRegistration: (binding) =>
          new AgentSessionLiveRegistration(binding, (mutation) =>
            Effect.map(mutation, (result) => result.value),
          ),
      };
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        liveSessionLifecycle: lifecycle,
        onConnectionReady: connected.resolve,
        prepareLiveSessionAdapter: (runtime) =>
          Effect.succeed({
            adapter: createLiveAdapter(runtime),
            startForwarding: () => Effect.void,
            discard: () => Effect.void,
          }),
        runtimeId: () => "runtime-unexpected-close",
      });

      const exits: string[] = [];
      const handle = await Effect.runPromise(
        starter.startRuntime(startInput(opencodeBinary, (message) => exits.push(message))),
      );
      try {
        await crashFakeRuntime(await connected.promise);
        await Effect.runPromise(
          Effect.promise(() => released.promise).pipe(Effect.timeout(PROCESS_CLEANUP_TIMEOUT_MS)),
        );
        expect(releasedRuntimeIds).toEqual(["runtime-unexpected-close"]);
        expect(exits).toEqual(["process exited with code 0"]);
      } finally {
        await Effect.runPromise(handle.stop());
      }
      expect(releasedRuntimeIds).toEqual(["runtime-unexpected-close"]);
      expect(exits).toHaveLength(1);
    } finally {
      await removeTestDirectory(root);
    }
  });

  test("reports a failed live release after a crash as a cleanup failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-live-close-cleanup-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      const connected = Promise.withResolvers<OpenCodeRuntimeConnection>();
      let releaseAttempts = 0;
      const lifecycle: RuntimeLiveSessionLifecyclePort = {
        registerRuntimeAdapter: () => Effect.void,
        releaseRuntime: () =>
          Effect.suspend(() => {
            releaseAttempts += 1;
            return releaseAttempts === 1
              ? Effect.fail(
                  new HostOperationError({ operation: "test.release", message: "adapter busy" }),
                )
              : Effect.succeed([]);
          }),
        createRuntimeRegistration: (binding) =>
          new AgentSessionLiveRegistration(binding, (mutation) =>
            Effect.map(mutation, (result) => result.value),
          ),
      };
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        liveSessionLifecycle: lifecycle,
        onConnectionReady: connected.resolve,
        prepareLiveSessionAdapter: (runtime) =>
          Effect.succeed({
            adapter: createLiveAdapter(runtime),
            startForwarding: () => Effect.void,
            discard: () => Effect.void,
          }),
        runtimeId: () => "runtime-crash-cleanup",
      });

      const exits: string[] = [];
      const cleanupFailure = Promise.withResolvers<string>();
      const handle = await Effect.runPromise(
        starter.startRuntime(
          startInput(opencodeBinary, (message) => exits.push(message), cleanupFailure.resolve),
        ),
      );
      try {
        await crashFakeRuntime(await connected.promise);
        const failure = await Effect.runPromise(
          Effect.promise(() => cleanupFailure.promise).pipe(
            Effect.timeout(PROCESS_CLEANUP_TIMEOUT_MS),
          ),
        );
        expect(exits).toHaveLength(1);
        expect(failure).toContain("adapter busy");
      } finally {
        // The failed release stays owned. The explicit stop retries it.
        await Effect.runPromise(handle.stop());
      }
      expect(releaseAttempts).toBe(2);
    } finally {
      await removeTestDirectory(root);
    }
  });

  test("reports a lost live observation once and ignores the later process exit", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-observation-lost-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      const connected = Promise.withResolvers<OpenCodeRuntimeConnection>();
      const releasedRuntimeIds: string[] = [];
      let observer: OpenCodeLiveSessionObserver | null = null;
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        liveSessionLifecycle: {
          registerRuntimeAdapter: () => Effect.void,
          releaseRuntime: (runtimeId) =>
            Effect.sync(() => {
              releasedRuntimeIds.push(runtimeId);
              return [];
            }),
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              Effect.map(mutation, (result) => result.value),
            ),
        },
        onConnectionReady: connected.resolve,
        prepareLiveSessionAdapter: (runtime, liveObserver) =>
          Effect.sync(() => {
            observer = liveObserver;
            return {
              adapter: createLiveAdapter(runtime),
              startForwarding: () => Effect.void,
              discard: () => Effect.void,
            };
          }),
        runtimeId: () => "runtime-observation-lost",
      });
      const exits: string[] = [];
      const handle = await Effect.runPromise(
        starter.startRuntime(startInput(opencodeBinary, (message) => exits.push(message))),
      );
      if (!observer) throw new Error("Expected the starter to pass a live-session observer.");
      const liveObserver: OpenCodeLiveSessionObserver = observer;

      liveObserver.onObservationLost("OpenCode live event observation failed: connection lost");
      liveObserver.onObservationLost("OpenCode live event observation failed: again");
      expect(exits).toEqual(["OpenCode live event observation failed: connection lost"]);

      await crashFakeRuntime(await connected.promise);
      await waitFor(() => releasedRuntimeIds.length === 1, PROCESS_CLEANUP_TIMEOUT_MS);
      expect(exits).toHaveLength(1);
      await Effect.runPromise(handle.stop());
      expect(exits).toHaveLength(1);
    } finally {
      await removeTestDirectory(root);
    }
  });

  test("does not report a lost live observation after a deliberate stop", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-observation-stop-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      let observer: OpenCodeLiveSessionObserver | null = null;
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        prepareLiveSessionAdapter: (runtime, liveObserver) =>
          Effect.sync(() => {
            observer = liveObserver;
            return {
              adapter: createLiveAdapter(runtime),
              startForwarding: () => Effect.void,
              discard: () => Effect.void,
            };
          }),
        runtimeId: () => "runtime-observation-stop",
      });
      const exits: string[] = [];
      const handle = await Effect.runPromise(
        starter.startRuntime(startInput(opencodeBinary, (message) => exits.push(message))),
      );
      if (!observer) throw new Error("Expected the starter to pass a live-session observer.");
      const liveObserver: OpenCodeLiveSessionObserver = observer;

      await Effect.runPromise(handle.stop());
      liveObserver.onObservationLost("OpenCode live event observation failed: aborted");

      expect(exits).toEqual([]);
    } finally {
      await removeTestDirectory(root);
    }
  });

  // This test starts a real fake runtime and waits for its process tree to stop.
  test("discards prepared observation when live-adapter registration fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-live-register-failure-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      let discardCalls = 0;
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        liveSessionLifecycle: {
          registerRuntimeAdapter: () =>
            Effect.fail(
              new HostOperationError({
                operation: "test.register-live-adapter",
                message: "live registration failed",
              }),
            ),
          releaseRuntime: () => Effect.succeed([]),
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              Effect.map(mutation, (result) => result.value),
            ),
        },
        prepareLiveSessionAdapter: (runtime) =>
          Effect.succeed({
            adapter: createLiveAdapter(runtime),
            startForwarding: () => Effect.void,
            discard: () =>
              Effect.sync(() => {
                discardCalls += 1;
              }),
          }),
        runtimeId: () => "runtime-register-failure",
      });

      const ownedCleanups: OwnedCleanup[] = [];
      await expect(
        Effect.runPromise(
          starter.startRuntime(startInput(opencodeBinary, undefined, undefined, ownedCleanups)),
        ),
      ).rejects.toThrow("live registration failed");
      // The host runs the owned cleanup, which discards the unregistered adapter.
      expect(discardCalls).toBe(0);
      await Effect.runPromise(runOwnedCleanup(ownedCleanups));
      expect(discardCalls).toBe(1);
    } finally {
      await removeTestDirectory(root);
    }
  }, 10_000);

  test("removes a registered live adapter when forwarding startup fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-live-forward-failure-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      const registeredRuntimeIds = new Set<string>();
      const releasedRuntimeIds: string[] = [];
      const lifecycle: RuntimeLiveSessionLifecyclePort = {
        registerRuntimeAdapter: (adapter) =>
          Effect.sync(() => {
            registeredRuntimeIds.add(adapter.binding.runtimeId);
          }),
        releaseRuntime: (runtimeId) =>
          Effect.sync(() => {
            registeredRuntimeIds.delete(runtimeId);
            releasedRuntimeIds.push(runtimeId);
            return [];
          }),
        createRuntimeRegistration: (binding) =>
          new AgentSessionLiveRegistration(binding, (mutation) =>
            Effect.map(mutation, (result) => result.value),
          ),
      };
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        liveSessionLifecycle: lifecycle,
        prepareLiveSessionAdapter: (runtime) =>
          Effect.succeed({
            adapter: createLiveAdapter(runtime),
            startForwarding: () =>
              Effect.fail(
                new HostOperationError({
                  operation: "test.start-forwarding",
                  message: "live forwarding failed",
                }),
              ),
            discard: () => Effect.void,
          }),
        runtimeId: () => "runtime-forward-failure",
      });

      const ownedCleanups: OwnedCleanup[] = [];
      await expect(
        Effect.runPromise(
          starter.startRuntime(startInput(opencodeBinary, undefined, undefined, ownedCleanups)),
        ),
      ).rejects.toThrow("live forwarding failed");
      await Effect.runPromise(runOwnedCleanup(ownedCleanups));
      expect(registeredRuntimeIds.size).toBe(0);
      expect(releasedRuntimeIds).toEqual(["runtime-forward-failure"]);
    } finally {
      await removeTestDirectory(root);
    }
    // Starts a real fake OpenCode process, which can outlast the host budget on Windows.
  }, 10_000);

  test("stops the OpenCode runtime process tree including descendants", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-starter-tree-"));
    let childPid: number | null = null;
    try {
      const childPidPath = join(root, "child.pid");
      const opencodeBinary = await createFakeOpenCode(root, { childPidPath });
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        runtimeId: () => "runtime-tree",
      });

      const exits: string[] = [];
      const handle = await Effect.runPromise(
        starter.startRuntime(startInput(opencodeBinary, (message) => exits.push(message))),
      );
      await waitFor(() => existsSync(childPidPath), PROCESS_START_TIMEOUT_MS);
      childPid = Number(await readFile(childPidPath, "utf8"));
      expect(processIsAlive(childPid)).toBe(true);

      await Effect.runPromise(handle.stop());
      const stoppedPid = childPid;
      await waitFor(() => !processIsAlive(stoppedPid), PROCESS_CLEANUP_TIMEOUT_MS);
      expect(exits).toEqual([]);
    } finally {
      if (childPid !== null && processIsAlive(childPid)) {
        process.kill(childPid, "SIGKILL");
      }
      await removeTestDirectory(root);
    }
  });

  test("retries a failed process-tree stop instead of reporting a false success", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-cleanup-retry-"));
    let runtimePid: number | null = null;
    try {
      const opencodeBinary = await createFakeOpenCode(root);
      let terminations = 0;
      const releases: string[] = [];
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        runtimeId: () => "runtime-retry",
        liveSessionLifecycle: {
          registerRuntimeAdapter: () => Effect.void,
          releaseRuntime: (runtimeId) =>
            Effect.sync(() => {
              releases.push(runtimeId);
              return [];
            }),
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              Effect.map(mutation, (result) => result.value),
            ),
        },
        processTreeTerminator: (input) => {
          runtimePid = input.pid;
          terminations += 1;
          return terminations === 1
            ? Effect.fail(
                new HostOperationError({
                  operation: "test.processTreeTerminator",
                  message: "process tree stayed alive",
                }),
              )
            : terminateProcessTree(input);
        },
      });

      const handle = await Effect.runPromise(starter.startRuntime(startInput(opencodeBinary)));
      const stopFailure = await Effect.runPromise(Effect.flip(handle.stop()));
      expect(stopFailure.message).toContain("process tree stayed alive");
      const pid = runtimePid;
      if (pid === null) throw new Error("The runtime did not start a process.");
      expect(processIsAlive(pid)).toBe(true);

      await Effect.runPromise(handle.stop());
      await waitFor(() => !processIsAlive(pid), PROCESS_CLEANUP_TIMEOUT_MS);
      expect(terminations).toBe(2);
      expect(releases).toEqual(["runtime-retry"]);
    } finally {
      if (runtimePid !== null && processIsAlive(runtimePid)) {
        await Effect.runPromise(forceStopProcessTree(runtimePid));
      }
      await removeTestDirectory(root);
    }
  });

  test("leaves a failed timeout cleanup to the owned cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-timeout-cleanup-failure-"));
    let runtimePid: number | null = null;
    try {
      const opencodeBinary = await createFakeOpenCode(root, { silent: true });
      const starter = createOpenCodeRuntimeStarter({
        systemCommands: createSystemCommands(),
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        startupTimeoutMs: 20,
        processTreeTerminator: ({ pid }) => {
          runtimePid = pid;
          return Effect.fail(
            new HostOperationError({
              operation: "test.processTreeTerminator",
              message: "process tree cleanup failed",
            }),
          );
        },
      });

      const ownedCleanups: OwnedCleanup[] = [];
      const failure = await Effect.runPromise(
        Effect.flip(
          starter.startRuntime(startInput(opencodeBinary, undefined, undefined, ownedCleanups)),
        ),
      );
      expect(failure.message).toContain("did not start. It was not ready within");
      await expect(Effect.runPromise(runOwnedCleanup(ownedCleanups))).rejects.toThrow(
        "process tree cleanup failed",
      );
    } finally {
      if (runtimePid !== null && processIsAlive(runtimePid)) {
        await Effect.runPromise(forceStopProcessTree(runtimePid));
      }
      await removeTestDirectory(root);
    }
    // Starts and force-stops a real fake OpenCode process, which can outlast the host budget.
  }, 10_000);

  test("rejects an empty saved executable path before it starts a process", async () => {
    const starter = createOpenCodeRuntimeStarter({});

    await expect(Effect.runPromise(starter.startRuntime(startInput("")))).rejects.toThrow(
      "Saved OpenCode path is empty",
    );
  });

  test("attaches the profile redactor to the OpenCode connection for both live sessions and probes", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-opencode-redact-starter-"));
    try {
      const opencodeBinary = await createFakeOpenCode(root, {});
      let receivedAdapterConnection: OpenCodeRuntimeConnection | undefined;
      let receivedReadyConnection: OpenCodeRuntimeConnection | undefined;
      const secret = "opencode-live-secret-99";
      const starter = createOpenCodeRuntimeStarter({
        toolDiscovery: createFakeToolDiscovery({ opencode: opencodeBinary }),
        onConnectionReady: (connection) => {
          receivedReadyConnection = connection;
        },
        runtimeProfileService: {
          resolveLaunchSettings: (profile) =>
            Effect.succeed({
              profile,
              env: { ...process.env },
              arguments: [],
              loginFolder: null,
              redact: (text: string) => text.replaceAll(secret, "[REDACTED]"),
            }),
        },
        prepareLiveSessionAdapter: (runtime, _observer, connection) => {
          receivedAdapterConnection = connection;
          return Effect.succeed({
            adapter: createLiveAdapter(runtime),
            startForwarding: () => Effect.void,
            discard: () => Effect.void,
          });
        },
      });

      const handle = await Effect.runPromise(starter.startRuntime(startInput(opencodeBinary)));
      try {
        expect(receivedAdapterConnection?.redact?.(`failed with ${secret}`)).toBe(
          "failed with [REDACTED]",
        );
        expect(receivedReadyConnection?.redact?.(`probe failed with ${secret}`)).toBe(
          "probe failed with [REDACTED]",
        );
        const password = receivedReadyConnection?.authentication.password ?? "";
        expect(password.length).toBeGreaterThan(0);
        expect(receivedReadyConnection?.redact?.(`auth ${password}`)).toBe(
          "auth [credential removed]",
        );
      } finally {
        await Effect.runPromise(handle.stop());
      }
    } finally {
      await removeTestDirectory(root);
    }
  }, 10_000);

  // Windows starts a cmd shim and stops the resulting process tree.
  test.skipIf(process.platform !== "win32")(
    "starts a Windows cmd OpenCode runtime from its saved path",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-opencode-path-starter-"));
      try {
        const startupPath = join(root, "opencode-started.json");
        const opencodeBinary = await createFakeOpenCode(root, { startedPath: startupPath });
        const pathWithFakeRuntime = `${root};${process.env.PATH ?? ""}`;
        const starter = createOpenCodeRuntimeStarter({
          systemCommands: createSystemCommandRunner({
            readEnv: () => ({ ...process.env, PATH: pathWithFakeRuntime, PATHEXT: ".CMD" }),
            platform: "win32",
          }),
          readEnv: () => ({ ...process.env, PATH: pathWithFakeRuntime, PATHEXT: ".CMD" }),
          runtimeId: () => "runtime-path",
        });

        expect(opencodeBinary.endsWith(".cmd")).toBe(true);
        const handle = await Effect.runPromise(starter.startRuntime(startInput(opencodeBinary)));

        expect(handle.runtime.runtimeId).toBe("runtime-path");
        expect(existsSync(startupPath)).toBe(true);
        expect(await Effect.runPromise(handle.stop())).toBeUndefined();
      } finally {
        await removeTestDirectory(root);
      }
    },
    10_000,
  );
});
