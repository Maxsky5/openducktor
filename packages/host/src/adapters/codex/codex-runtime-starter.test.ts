import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { terminateProcessTree } from "../../infrastructure/process/process-tree";
import { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";
import type { CodexAppServerStreamEvent } from "../../ports/codex-app-server-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeHandle, RuntimeStartInput } from "../../ports/runtime-registry-port";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../test-support/service-test-doubles";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createSystemCommandRunner } from "../system/system-command-runner";
import { createCodexAppServerTransportRegistry as createTransportRegistry } from "./codex-app-server-transport-registry";
import {
  createStarter,
  PROCESS_TEST_TIMEOUT_MS,
  PROCESS_WAIT_MS,
  processIsAlive,
  stubCommands,
  stubTools,
  codexStartInput,
  waitFor,
  writeCodex,
} from "./codex-runtime-starter.test-support";

describe("createCodexRuntimeStarter", () => {
  test.each(["spawn", "initialize", "register", "forward"])(
    "cleans up startup failure at %s",
    async (stage) => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-startup-failure-"));
      const runtimePidPath = join(root, "runtime.pid");
      let discardCount = 0;
      let releaseCount = 0;
      const exits: string[] = [];
      const startupFailure = new HostOperationError({
        operation: "test.startup",
        message: `${stage} failed`,
      });
      try {
        const options: Parameters<typeof writeCodex>[1] = { runtimePidPath };
        if (stage === "initialize") options.initializeError = startupFailure.message;
        const binary = await writeCodex(root, options);
        const codexBinary = stage === "spawn" ? join(root, "missing") : binary;
        const codexAppServer = createTransportRegistry();
        const starter = createStarter({
          codexAppServer,
          toolDiscovery: stubTools({ codex: codexBinary }),
          runtimeId: () => "runtime-startup-failure",
          requestTimeoutMs: 4_000,
          liveSessionLifecycle: {
            registerRuntimeAdapter: () =>
              stage === "register" ? Effect.fail(startupFailure) : Effect.void,
            releaseRuntime: () =>
              Effect.sync(() => {
                releaseCount += 1;
                return [];
              }),
            createRuntimeRegistration: (binding) =>
              new AgentSessionLiveRegistration(binding, (mutation) =>
                mutation.pipe(Effect.map((result) => result.value)),
              ),
          },
          prepareLiveSessionAdapter: (runtime) =>
            Effect.succeed({
              adapter: createAgentSessionRuntimeAdapterTestDouble(
                {
                  runtimeId: runtime.runtimeId,
                  runtimeKind: "codex",
                  runtimeProfileId: runtime.runtimeProfileId ?? "codex",
                },
                {},
              ),
              emitRuntimeEvent: () => {},
              startForwarding: () =>
                stage === "forward" ? Effect.fail(startupFailure) : Effect.void,
              discard: () =>
                Effect.sync(() => {
                  discardCount += 1;
                }),
            }),
          processTreeTerminator: (input) =>
            terminateProcessTree(input).pipe(
              Effect.andThen(
                stage === "register"
                  ? Effect.fail(
                      new HostOperationError({
                        operation: "test.cleanup",
                        message: "cleanup failure during startup",
                      }),
                    )
                  : Effect.void,
              ),
            ),
        });
        const ownedCleanups: Parameters<RuntimeStartInput["ownCleanup"]>[0][] = [];
        const failure = await Effect.runPromise(
          Effect.flip(starter.startRuntime(codexStartInput(codexBinary, exits, [], ownedCleanups))),
        );
        if (stage === "spawn") expect(failure.message).toContain("no valid pid");
        else expect(failure.message).toContain(startupFailure.message);
        // The starter leaves cleanup to the host, which runs the owned cleanup once.
        expect(failure.message).not.toContain("Cleanup failed");
        expect(ownedCleanups).toHaveLength(1);
        const [ownedCleanup] = ownedCleanups;
        if (!ownedCleanup) throw new Error("Startup must hand its cleanup to the host.");
        const cleanup = await Effect.runPromise(Effect.result(ownedCleanup));
        if (stage === "register") {
          if (cleanup._tag !== "Failure") throw new Error("The owned cleanup must fail.");
          expect(cleanup.failure.message).toContain("cleanup failure during startup");
        } else {
          expect(cleanup._tag).toBe("Success");
        }
        expect(discardCount).toBe(stage === "forward" ? 0 : 1);
        expect(releaseCount).toBe(stage === "forward" ? 1 : 0);
        expect(exits).toEqual([]);
        if (stage === "spawn") {
          expect(existsSync(runtimePidPath)).toBe(false);
        } else {
          const pid = Number(await readFile(runtimePidPath, "utf8"));
          await waitFor(() => !processIsAlive(pid), PROCESS_WAIT_MS);
        }
        await expect(
          Effect.runPromise(
            codexAppServer.request({
              runtimeId: "runtime-startup-failure",
              method: "thread/loaded/list",
              params: {},
            }),
          ),
        ).rejects.toThrow("Codex app-server transport not found");
      } finally {
        await removeTestDirectory(root);
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
  test(
    "starts the shared app-server without workspace MCP data and stops its descendants",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-starter-"));
      const runtimePidPath = join(root, "runtime.pid");
      const childPidPath = join(root, "child.pid");
      let handle: RuntimeHandle | null = null;
      let childPid: number | null = null;
      const exits: string[] = [];
      try {
        const launchDirectory = await realpath(await mkdtemp(join(root, "home-")));
        const capturePath = join(root, "capture.json");
        const codexBinary = await writeCodex(root, { runtimePidPath, childPidPath });
        const codexAppServer = createTransportRegistry();
        const starter = createStarter({
          codexAppServer,
          toolDiscovery: stubTools({ codex: codexBinary }),
          launchDirectory,
          // A host started from a workspace terminal can inherit workspace MCP values.
          readEnv: () => ({
            ...process.env,
            CODEX_CAPTURE_PATH: capturePath,
            NO_PROXY: "corp.example",
            no_proxy: undefined,
            ODT_WORKSPACE_ID: "inherited-workspace",
            ODT_HOST_URL: "http://127.0.0.1:14327",
            ODT_HOST_TOKEN: "inherited-token",
            ODT_FORBID_WORKSPACE_ID_INPUT: "true",
            ODT_ALLOWED_TOOLS: "odt_read_task",
            ODT_RUNTIME_KIND: "claude",
            ODT_RUNTIME_SESSION_ID: "inherited-session",
          }),
          clientVersion: "0.3.1-test",
          requestTimeoutMs: 4_000,
          now: () => new Date("2026-05-10T10:00:00.000Z"),
          runtimeId: () => "runtime-1",
        });
        handle = await Effect.runPromise(starter.startRuntime(codexStartInput(codexBinary, exits)));
        const runtimePid = Number(await readFile(runtimePidPath, "utf8"));
        const descendantPid = Number(await readFile(childPidPath, "utf8"));
        expect(runtimePid).toBeGreaterThan(0);
        expect(descendantPid).toBeGreaterThan(0);
        childPid = descendantPid;
        expect(processIsAlive(runtimePid)).toBe(true);
        expect(processIsAlive(descendantPid)).toBe(true);

        expect(handle.runtime).toEqual({
          kind: "codex",
          runtimeProfileId: "codex",
          runtimeId: "runtime-1",
          runtimeRoute: { type: "stdio", identity: "runtime-1" },
          startedAt: "2026-05-10T10:00:00.000Z",
          descriptor: RUNTIME_DESCRIPTORS_BY_KIND.codex,
        });
        expect(handle.configuredExecutablePath).toBe(codexBinary);
        expect(handle.effectiveExecutablePath).toBe(codexBinary);
        const threads = await Effect.runPromise(
          codexAppServer.request({
            runtimeId: "runtime-1",
            method: "thread/loaded/list",
            params: { cursor: null },
          }),
        );
        expect(threads).toEqual({ data: [], nextCursor: null });
        const capture = JSON.parse(await readFile(capturePath, "utf8"));
        expect(capture).toEqual({
          env: {},
          cwd: launchDirectory,
          initializeVersion: "0.3.1-test",
          // An override of `shell_environment_policy` would win over the config.toml of the user.
          args: ["app-server"],
          noProxy: ["corp.example,127.0.0.1", "corp.example,127.0.0.1"],
        });

        await Effect.runPromise(handle.stop());
        handle = null;
        await waitFor(
          () => !processIsAlive(runtimePid) && !processIsAlive(descendantPid),
          PROCESS_WAIT_MS,
        );
        expect(exits).toEqual([]);
        const failure = await Effect.runPromise(
          Effect.flip(
            codexAppServer.request({
              runtimeId: "runtime-1",
              method: "thread/loaded/list",
              params: {},
            }),
          ),
        );
        expect(failure.message).toContain(
          "Codex app-server transport not found for runtime runtime-1",
        );
      } finally {
        try {
          if (handle !== null) await Effect.runPromise(handle.stop());
        } finally {
          if (childPid !== null && processIsAlive(childPid)) process.kill(childPid, "SIGKILL");
          await removeTestDirectory(root);
        }
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  test(
    "reports an unexpected app-server exit once after startup",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-starter-crash-"));
      const runtimePidPath = join(root, "runtime.pid");
      const exits: string[] = [];
      const reported = Promise.withResolvers<void>();
      try {
        const codexBinary = await writeCodex(root, { runtimePidPath });
        const codexAppServer = createTransportRegistry();
        const starter = createStarter({
          systemCommands: stubCommands(),
          codexAppServer,
          toolDiscovery: stubTools({ codex: codexBinary }),
          requestTimeoutMs: 4_000,
          runtimeId: () => "runtime-crash",
        });
        const handle = await Effect.runPromise(
          starter.startRuntime({
            ...codexStartInput(codexBinary),
            onRuntimeExit(message) {
              exits.push(message);
              reported.resolve();
            },
          }),
        );
        const pid = Number(await readFile(runtimePidPath, "utf8"));

        try {
          process.kill(pid, "SIGKILL");
          await Effect.runPromise(
            Effect.promise(() => reported.promise).pipe(Effect.timeout(PROCESS_WAIT_MS)),
          );
        } finally {
          // A later stop shares the finished cleanup and must not report a second exit.
          await Effect.runPromise(handle.stop());
        }

        expect(exits).toHaveLength(1);
        // Windows has no signals: a killed process exits with code 1.
        const exitDescription =
          process.platform === "win32" ? "with code 1" : "from signal SIGKILL";
        // stdout can close before the process reports its exit.
        const messages = [
          `Codex app-server closed: process exited ${exitDescription} for runtime runtime-crash`,
          "Codex app-server stdout closed unexpectedly for runtime runtime-crash",
        ];
        expect(messages.some((message) => exits[0]?.startsWith(message))).toBe(true);
        await expect(
          Effect.runPromise(
            codexAppServer.request({
              runtimeId: "runtime-crash",
              method: "thread/loaded/list",
              params: {},
            }),
          ),
        ).rejects.toThrow("Codex app-server transport not found");
      } finally {
        await removeTestDirectory(root);
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  test(
    "reports Codex process exit details during startup initialization",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-startup-exit-"));
      try {
        const codexBinary = await writeCodex(root, {
          exitBeforeInitialize: { code: 42, stderr: "codex exploded before initialize" },
        });
        const codexAppServer = createTransportRegistry();
        const starter = createStarter({
          systemCommands: stubCommands(),
          codexAppServer,
          toolDiscovery: stubTools({ codex: codexBinary }),
          requestTimeoutMs: 4_000,
          runtimeId: () => "runtime-startup-exit",
        });

        await expect(
          Effect.runPromise(starter.startRuntime(codexStartInput(codexBinary))),
        ).rejects.toThrow(
          // Windows can deliver the stdout close before the exit event wins the 25 ms race.
          /Codex app-server (?:closed: process exited with code 42|stdout closed unexpectedly) for runtime runtime-startup-exit: codex exploded before initialize/s,
        );
      } finally {
        await removeTestDirectory(root);
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  test(
    "unregisters Codex and rejects pending requests before process-tree cleanup",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-transport-first-"));
      try {
        const runtimeId = "runtime-transport-first";
        const codexBinary = await writeCodex(root, {
          hangRequestMethods: ["thread/loaded/list"],
        });
        const codexAppServer = createTransportRegistry();
        const requestReceived = Promise.withResolvers<void>();
        const processCleanupStarted = Promise.withResolvers<void>();
        const releaseProcessCleanup = Promise.withResolvers<void>();

        const starter = createStarter({
          codexAppServer,
          readEnv: () => ({ ...process.env, PATH: `${root}:${process.env.PATH ?? ""}` }),
          prepareLiveSessionAdapter: (runtime) =>
            Effect.succeed({
              adapter: createAgentSessionRuntimeAdapterTestDouble(
                {
                  runtimeId: runtime.runtimeId,
                  runtimeKind: "codex",
                  runtimeProfileId: runtime.runtimeProfileId ?? "codex",
                },
                {},
              ),
              emitRuntimeEvent: (event) => {
                if (
                  event.kind === "notification" &&
                  event.message.method === "thread/status/changed"
                ) {
                  requestReceived.resolve();
                }
              },
              startForwarding: () => Effect.void,
              discard: () => Effect.void,
            }),
          processTreeTerminator: () =>
            Effect.gen(function* () {
              processCleanupStarted.resolve();
              yield* Effect.promise(() => releaseProcessCleanup.promise);
              return yield* Effect.fail(
                new HostOperationError({
                  operation: "process-tree.stop",
                  message: "process tree stayed alive",
                }),
              );
            }),
          requestTimeoutMs: 4_000,
          runtimeId: () => runtimeId,
          stopTimeoutMs: 25,
          toolDiscovery: stubTools({ codex: codexBinary }),
        });

        const handle = await Effect.runPromise(starter.startRuntime(codexStartInput(codexBinary)));
        const stop = () => Effect.runPromise(Effect.result(handle.stop()));
        const listThreads = () =>
          Effect.runPromise(
            Effect.result(
              codexAppServer.request({ runtimeId, method: "thread/loaded/list", params: {} }),
            ),
          );
        let stopping: ReturnType<typeof stop> | undefined;
        try {
          const request = listThreads();
          expect(await Promise.race([requestReceived.promise, request])).toBeUndefined();
          stopping = stop();
          expect(await Promise.race([processCleanupStarted.promise, stopping])).toBeUndefined();
          expect(await request).toMatchObject({
            _tag: "Failure",
            failure: {
              message: `Codex app-server transport for runtime ${runtimeId} is shutting down`,
            },
          });
          expect(await listThreads()).toMatchObject({
            _tag: "Failure",
            failure: { message: `Codex app-server transport not found for runtime ${runtimeId}` },
          });
        } finally {
          releaseProcessCleanup.resolve();
          stopping ??= stop();
          await stopping;
        }
        expect(await stopping).toMatchObject({
          _tag: "Failure",
          failure: { message: expect.stringContaining("process tree: process tree stayed alive") },
        });
      } finally {
        await removeTestDirectory(root);
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  test.skipIf(process.platform !== "win32")(
    "starts a Windows PATH-discovered cmd Codex app-server runtime",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-path-starter-"));
      const originalCapturePath = process.env.CODEX_CAPTURE_PATH;
      try {
        const capturePath = join(root, "capture.json");
        process.env.CODEX_CAPTURE_PATH = capturePath;
        const codexBinary = await writeCodex(root);
        const codexAppServer = createTransportRegistry();
        const pathWithFakeRuntime = `${root};${process.env.PATH ?? ""}`;
        const localAppData = join(root, "local-app-data");
        const starter = createStarter({
          systemCommands: createSystemCommandRunner({
            readEnv: () => ({
              ...process.env,
              LOCALAPPDATA: localAppData,
              PATH: pathWithFakeRuntime,
              PATHEXT: ".CMD",
            }),
            platform: "win32",
          }),
          readEnv: () => ({
            ...process.env,
            LOCALAPPDATA: localAppData,
            PATH: pathWithFakeRuntime,
            PATHEXT: ".CMD",
          }),
          codexAppServer,
          clientVersion: "0.3.1-test",
          requestTimeoutMs: 4_000,
          runtimeId: () => "runtime-path",
        });

        expect(codexBinary.endsWith(".cmd")).toBe(true);
        const handle = await Effect.runPromise(starter.startRuntime(codexStartInput(codexBinary)));

        expect(handle.runtime.runtimeId).toBe("runtime-path");
        const capture = JSON.parse(await readFile(capturePath, "utf8"));
        expect(capture.args).toContain("app-server");
        await expect(Effect.runPromise(handle.stop())).resolves.toBeUndefined();
      } finally {
        if (originalCapturePath === undefined) {
          delete process.env.CODEX_CAPTURE_PATH;
        } else {
          process.env.CODEX_CAPTURE_PATH = originalCapturePath;
        }
        await removeTestDirectory(root);
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  test(
    "prepares live observation before transport events and registers before forwarding",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-starter-events-"));
      try {
        const codexBinary = await writeCodex(root, { emitStreamEvents: true });
        const codexAppServer = createTransportRegistry();
        const events: CodexAppServerStreamEvent[] = [];
        const received = Promise.withResolvers<void>();
        const order: string[] = [];
        const liveSessionLifecycle = {
          registerRuntimeAdapter: () =>
            Effect.sync(() => {
              order.push("register");
            }),
          releaseRuntime: () =>
            Effect.sync(() => {
              order.push("release");
              return [];
            }),
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              mutation.pipe(Effect.map((result) => result.value)),
            ),
        } satisfies RuntimeLiveSessionLifecyclePort;
        const starter = createStarter({
          systemCommands: stubCommands(),
          codexAppServer,
          toolDiscovery: stubTools({ codex: codexBinary }),
          liveSessionLifecycle,
          prepareLiveSessionAdapter: (runtime) =>
            Effect.sync(() => {
              order.push("prepare");
              return {
                adapter: createAgentSessionRuntimeAdapterTestDouble(
                  {
                    runtimeId: runtime.runtimeId,
                    runtimeKind: "codex",
                    runtimeProfileId: runtime.runtimeProfileId ?? "codex",
                  },
                  {},
                ),
                emitRuntimeEvent: (event: CodexAppServerStreamEvent) => {
                  order.push("event");
                  events.push(event);
                  if (events.length === 2) received.resolve();
                },
                startForwarding: () =>
                  Effect.sync(() => {
                    order.push("forward");
                  }),
                discard: () => Effect.void,
              };
            }),
          requestTimeoutMs: 4000,
          runtimeId: () => "runtime-events",
        });
        const handle = await Effect.runPromise(starter.startRuntime(codexStartInput(codexBinary)));
        try {
          await Effect.runPromise(
            Effect.promise(() => received.promise).pipe(Effect.timeout("1 second")),
          );
        } finally {
          await Effect.runPromise(handle.stop());
        }
        expect(order[0]).toBe("prepare");
        expect(order.filter((step) => step !== "event")).toEqual([
          "prepare",
          "register",
          "forward",
          "release",
        ]);
        expect(events).toEqual([
          {
            runtimeId: "runtime-events",
            kind: "notification",
            receivedAt: expect.any(String),
            message: {
              method: "thread/status/changed",
              params: { threadId: "thread-1", status: { type: "idle" } },
            },
          },
          {
            runtimeId: "runtime-events",
            kind: "server_request",
            receivedAt: expect.any(String),
            message: {
              id: 99,
              method: "execCommandApproval",
              params: {
                conversationId: "thread-1",
                callId: "call-1",
                approvalId: null,
                command: ["true"],
                cwd: "/repo",
                reason: null,
                parsedCmd: [],
              },
            },
          },
        ]);
      } finally {
        await removeTestDirectory(root);
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  test.each(["child close", "fatal transport"])(
    "releases the adapter when %s occurs while registration settles",
    async (failureKind) => {
      const root = await mkdtemp(join(tmpdir(), "odt-codex-starter-registration-close-"));
      const runtimePidPath = join(root, "runtime.pid");
      const fatalMessagePath = join(root, "fatal.json");
      let runtimePid: number | null = null;
      let finishRegistration = (): void => {};
      let markRegistrationStarted = (): void => {};
      const registrationGate = new Promise<void>((resolve) => {
        finishRegistration = resolve;
      });
      const registrationStarted = new Promise<void>((resolve) => {
        markRegistrationStarted = resolve;
      });
      const registeredRuntimeIds = new Set<string>();
      let discardCount = 0;
      let releaseCount = 0;

      try {
        const codexBinary = await writeCodex(root, { runtimePidPath, fatalMessagePath });
        const codexAppServer = createTransportRegistry();
        const liveSessionLifecycle = {
          registerRuntimeAdapter: (adapter) =>
            Effect.promise(async () => {
              registeredRuntimeIds.add(adapter.binding.runtimeId);
              markRegistrationStarted();
              await registrationGate;
            }),
          releaseRuntime: (releasedRuntimeId: string) =>
            Effect.sync(() => {
              releaseCount += 1;
              registeredRuntimeIds.delete(releasedRuntimeId);
              return [];
            }),
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              mutation.pipe(Effect.map((result) => result.value)),
            ),
        } satisfies RuntimeLiveSessionLifecyclePort;
        const starter = createStarter({
          systemCommands: stubCommands(),
          codexAppServer,
          toolDiscovery: stubTools({ codex: codexBinary }),
          liveSessionLifecycle,
          prepareLiveSessionAdapter: (runtime) =>
            Effect.succeed({
              adapter: createAgentSessionRuntimeAdapterTestDouble(
                {
                  runtimeId: runtime.runtimeId,
                  runtimeKind: runtime.kind,
                  runtimeProfileId: runtime.runtimeProfileId ?? runtime.kind,
                },
                {},
              ),
              emitRuntimeEvent: () => {},
              startForwarding: () =>
                Effect.fail(
                  new HostOperationError({
                    operation: "test.startForwarding",
                    message: "Forwarding cannot start after the runtime closes.",
                  }),
                ),
              discard: () =>
                Effect.sync(() => {
                  discardCount += 1;
                }),
            }),
          requestTimeoutMs: 4_000,
          runtimeId: () => "runtime-registration-close",
        });

        const startup = Effect.runPromise(
          Effect.flip(starter.startRuntime(codexStartInput(codexBinary))),
        );
        await registrationStarted;
        await waitFor(() => existsSync(runtimePidPath), PROCESS_WAIT_MS);
        const pid = Number(await readFile(runtimePidPath, "utf8"));
        runtimePid = pid;
        if (failureKind === "child close") {
          process.kill(pid, "SIGTERM");
          await waitFor(() => !processIsAlive(pid), PROCESS_WAIT_MS);
        } else {
          await writeFile(fatalMessagePath, JSON.stringify({ id: 999, result: {} }));
          // Wait for the existing transport to reject work before registration settles.
          await waitFor(async () => {
            const result = await Effect.runPromise(
              Effect.result(
                codexAppServer.request({
                  runtimeId: "runtime-registration-close",
                  method: "thread/loaded/list",
                  params: {},
                }),
              ),
            );
            return result._tag === "Failure";
          }, PROCESS_WAIT_MS);
        }
        await expect(
          Effect.runPromise(
            codexAppServer.request({
              runtimeId: "runtime-registration-close",
              method: "thread/loaded/list",
              params: { cursor: null },
            }),
          ),
        ).rejects.toThrow();

        finishRegistration();

        const failure = await startup;
        if (failureKind === "fatal transport")
          expect(failure.message).toContain("unexpected id 999");
        expect(releaseCount).toBe(1);
        expect(discardCount).toBe(0);
        expect(registeredRuntimeIds).toEqual(new Set());
        await waitFor(() => !processIsAlive(pid), PROCESS_WAIT_MS);
        await expect(
          Effect.runPromise(
            codexAppServer.request({
              runtimeId: "runtime-registration-close",
              method: "thread/loaded/list",
              params: {},
            }),
          ),
        ).rejects.toThrow("Codex app-server transport not found");
      } finally {
        finishRegistration();
        if (runtimePid !== null && processIsAlive(runtimePid)) {
          process.kill(runtimePid, "SIGKILL");
        }
        await removeTestDirectory(root);
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});
