import { afterEach, describe, expect, test } from "bun:test";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { RUNNER_FIRST_START_WAIT_CAPABILITY } from "@openducktor/contracts/runner-link";
import { Deferred, Effect, Fiber } from "effect";
import { createWorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { openTestRunnerLink } from "../../../test-support/test-runner-link";
import type { RuntimeQueryAdapter } from "../../../ports/runtime-query-adapter-port";
import type { RuntimeQuerySessionAccess } from "../../../ports/runtime-query-read-port";
import { RuntimeQueryError, runtimeQueryError } from "../../../ports/runtime-query-error";
import { createWorktreeGateOperationHandlers } from "../../../interface/runner-link/runner/runtime-operation-handlers";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  unservedRunnerOperations,
  ignoreSessionFacts,
  unservedServerRequests,
} from "../../../test-support/runner-link-stubs";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
} from "../../../test-support/service-test-doubles";
import {
  createRemoteRuntimeQueryReads,
  createRemoteWorktreeGates,
  createServerRuntimeLink,
} from "./remote-runtime-ports";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const links: Array<{ close(): void }> = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

type LiveOverrides = Parameters<typeof testRunnerLiveDeps>[0];

const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo",
  externalSessionId: "session-1",
};
const policyBound = { ...ref, runtimePolicy: { kind: "opencode" as const } };

describe("remote runtime ports", () => {
  test("runtime reads check the session and the runtime on the runner in one call", async () => {
    let runtimeId = "runtime-1";
    const histories: boolean[] = [];
    const ownerLookups: string[] = [];
    const adapter = (): RuntimeQueryAdapter => ({
      binding: { runtimeKind: "opencode", runtimeProfileId: "opencode", runtimeId },
      readSnapshot: (input) => Effect.succeed({ type: "missing", ref: input }),
      queries: {
        loadRuntimeCatalog: (_input, runtimeLabel) =>
          Effect.succeed({
            runtime: { ...RUNTIME_DESCRIPTORS_BY_KIND.opencode, label: runtimeLabel },
          }),
        searchFiles: (input) =>
          Effect.fail(
            runtimeQueryError("searchFiles", input, "scope_mismatch", "Select a workspace folder."),
          ),
        loadSessionHistory: (_input, { withDeniedToolParts }) =>
          Effect.sync(() => {
            histories.push(withDeniedToolParts);
            return [];
          }),
        // A runtime that the runner replaces during the read does not supply its data.
        loadSessionTodos: () =>
          Effect.sync(() => {
            runtimeId = "runtime-2";
            return [];
          }),
        loadSessionMcpServers: () =>
          Effect.succeed({
            availability: "live" as const,
            note: null,
            servers: [
              { name: "github", state: "connected" as const, hiddenForSession: true, error: null },
            ],
          }),
        loadSessionDiff: () => Effect.succeed([]),
        loadFileStatus: () => Effect.succeed([]),
        resolveSessionParent: () => Effect.succeed("parent-1"),
      },
    });
    const opencode = RUNTIME_DESCRIPTORS_BY_KIND.opencode;
    const live = testRunnerLiveDeps({
      // SAFETY: these tests call no live session operation, so the runner never reads the live state.
      live: {} as LiveOverrides["live"],
      resolveSessionProfileId: () => Effect.die(new Error("The test resolves no profile.")),
      runtimeRegistry: {
        status: () => Effect.succeed(null),
        requireReady: () =>
          Effect.sync(() => ({
            runtimeId,
            kind: "opencode" as const,
            runtimeProfileId: "opencode",
            runtimeRoute: { type: "local_http" as const, endpoint: "http://127.0.0.1:7777" },
            startedAt: "2026-12-11T10:00:00.000Z",
            descriptor: {
              ...opencode,
              capabilities: {
                ...opencode.capabilities,
                optionalSurfaces: {
                  ...opencode.capabilities.optionalSurfaces,
                  supportsTodos: true,
                },
              },
            },
          })),
        probeSessionStatus: () => Effect.die(new Error("The test probes no session.")),
        stopSession: () => Effect.die(new Error("The test stops no session.")),
      },
      queryAdapters: {
        resolveForScope: () => Effect.sync(adapter),
        findOwnerProfileId: ({ externalSessionId }) =>
          Effect.sync(() => {
            ownerLookups.push(externalSessionId);
            return "opencode";
          }),
      },
    });
    const link = await openRunnerCoreLink(
      {
        git: createGitPortTestDouble({
          canonicalizePath: (path) => Effect.succeed(path),
          isGitRepository: () => Effect.succeed(true),
        }),
        filesystem: createFilesystemPortTestDouble({
          canonicalize: (path) => Effect.succeed(path),
        }),
        store: createRunnerStoreTestPorts({
          checkouts: createWorkspaceCheckoutsTestDouble([
            { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
          ]),
        }),
      },
      () => live,
    );
    links.push(link);
    const reads = createRemoteRuntimeQueryReads(link.runner);
    const workflowScope = {
      kind: "workflow" as const,
      workspaceId: "repo",
      taskId: "task-1",
      role: "build" as const,
    };

    expect(await run(reads.loadSessionMcpServers(ref))).toMatchObject({
      availability: "live",
      servers: [{ name: "github", hiddenForSession: true }],
    });
    ownerLookups.length = 0;
    expect(await run(reads.loadRuntimeCatalog(ref))).toMatchObject({
      runtime: { label: opencode.label },
    });
    // A catalog read for a session reads the catalog of the profile that owns the session.
    expect(ownerLookups).toEqual(["session-1"]);

    // The runner checks the session of a task read with the session records of the server.
    const taskRead = { ...policyBound, sessionScope: workflowScope };
    const owned: RuntimeQuerySessionAccess = {
      kind: "task",
      acceptedHandoff: false,
      records: [
        { ...ref, role: "build", runtimeProfileId: "opencode" },
        { ...ref, externalSessionId: "session-2", role: "qa", runtimeProfileId: "opencode" },
      ],
    };
    expect(await run(reads.loadSessionHistory(taskRead, owned))).toEqual({
      history: [],
      exposesCompletionState: opencode.capabilities.history.exposesCompletionState,
    });
    expect(
      await run(reads.loadSessionHistory(taskRead, { kind: "staged_handoff", member: true })),
    ).toMatchObject({ history: [] });
    expect(histories).toEqual([true, false]);

    const unstaged = await run(
      Effect.flip(reads.loadSessionHistory(taskRead, { kind: "staged_handoff", member: false })),
    );
    expect(unstaged.failure.detail).toBe(
      "The staged handoff session is unavailable. Reopen the chat and check delivery again.",
    );
    expect(histories).toEqual([true, false]);

    const refused = await run(Effect.flip(reads.searchFiles({ ...ref, query: "a" })));
    expect(refused).toBeInstanceOf(RuntimeQueryError);
    expect(refused.failure).toMatchObject({ code: "scope_mismatch", operation: "searchFiles" });

    const otherRole = await run(
      Effect.flip(reads.loadSessionTodos({ ...taskRead, externalSessionId: "session-2" }, owned)),
    );
    expect(otherRole.failure.detail).toBe(
      "The selected session belongs to a different workflow role. Select the matching session.",
    );
    const replaced = await run(Effect.flip(reads.loadSessionTodos(taskRead, owned)));
    expect(replaced).toBeInstanceOf(RuntimeQueryError);
    expect(replaced.failure).toMatchObject({
      code: "runtime_unavailable",
      detail: "The runtime changed during this read. Reload the runtime data.",
    });

    // A read of a workspace without a checkout on the runner fails before the runtime read.
    const missing = await run(Effect.flip(reads.loadFileStatus({ ...ref, workspaceId: "other" })));
    expect(missing).toBeInstanceOf(RuntimeQueryError);
    expect(missing.failure).toMatchObject({ code: "scope_mismatch", operation: "loadFileStatus" });
  });
});

test("asks only a runner that supports it to wait for the first runtime start", async () => {
  const requests: unknown[] = [];
  const link = await openTestRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => ({
      operations: {
        ...unservedRunnerOperations(),
        "runtime.requireReady": (input) => {
          requests.push(input);
          return Effect.fail(new Error("The runtime is starting."));
        },
      },
      invokeCommand: () => Promise.reject(new Error("The test relays no command.")),
    }),
    serverSide: () => ({
      requests: unservedServerRequests(),
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      applySessionFact: ignoreSessionFacts,
    }),
    reportFailure: (cause) => {
      throw cause;
    },
  });
  links.push(link);
  const { runner, capabilities } = link.serverEnd;
  for (const supported of [capabilities, new Set<string>()]) {
    const { registry } = createServerRuntimeLink(runner, supported);
    await run(Effect.flip(registry.requireReady("codex", { waitForFirstStart: true })));
  }
  expect(capabilities.has(RUNNER_FIRST_START_WAIT_CAPABILITY)).toBe(true);
  expect(requests).toEqual([
    { runtimeProfileId: "codex", waitForFirstStart: true },
    { runtimeProfileId: "codex" },
  ]);
});

describe("remote worktree gates", () => {
  const openGates = async () => {
    const gates = createWorktreeGates();
    const operations = {
      ...unservedRunnerOperations(),
      ...createWorktreeGateOperationHandlers(gates),
    };
    const link = await openTestRunnerLink({
      runnerId: TEST_RUNNER_ID,
      appVersion: "1.0.0",
      runnerSide: () => ({
        operations,
        invokeCommand: () => Promise.reject(new Error("The test relays no command.")),
      }),
      serverSide: () => ({
        requests: unservedServerRequests(),
        onHostEvent: () => {},
        onHostEventBatch: () => {},
        applySessionFact: ignoreSessionFacts,
      }),
      reportFailure: (cause) => {
        throw cause;
      },
    });
    links.push(link);
    return { link, gates, remote: createRemoteWorktreeGates(link.serverEnd.runner) };
  };

  test("a server write hold holds the runner reads until the server scope closes", async () => {
    const { gates, remote } = await openGates();
    const calls: string[] = [];
    const holding = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const writer = Effect.runFork(
      Effect.scoped(
        Effect.gen(function* () {
          yield* remote.acquireWorktreeLifecycle(["/repo/tree"]);
          // The fiber that holds the gate reads the same worktree at once.
          yield* remote.runWorktreeRead(
            "/repo/tree",
            Effect.sync(() => calls.push("server read")),
          );
          yield* Deferred.succeed(holding, undefined);
          yield* Deferred.await(release);
          calls.push("write done");
        }),
      ),
    );
    await run(Deferred.await(holding));
    const reader = Effect.runFork(
      gates.runWorktreeRead(
        "/repo/tree",
        Effect.sync(() => calls.push("runtime read")),
      ),
    );
    await run(Effect.yieldNow);
    expect(calls).toEqual(["server read"]);

    await run(Deferred.succeed(release, undefined));
    await run(Fiber.join(writer));
    await run(Fiber.join(reader));
    expect(calls).toEqual(["server read", "write done", "runtime read"]);
  });

  /** Runs a runtime read of the runner, which waits while a server write hold holds the path. */
  const runnerRead = (gates: ReturnType<typeof createWorktreeGates>, calls: string[]) =>
    Effect.runFork(
      gates.runWorktreeRead(
        "/repo/tree",
        Effect.sync(() => calls.push("runtime read")),
      ),
    );

  test("an interrupted holder releases its gate on the runner", async () => {
    const { gates, remote } = await openGates();
    const calls: string[] = [];
    const held = Deferred.makeUnsafe<void>();
    const writer = Effect.runFork(
      Effect.scoped(
        remote
          .acquireWorktreeLifecycle(["/repo/tree"])
          .pipe(Effect.andThen(Deferred.succeed(held, undefined)), Effect.andThen(Effect.never)),
      ),
    );
    await run(Deferred.await(held));
    const reader = runnerRead(gates, calls);
    await Bun.sleep(20);
    expect(calls).toEqual([]);

    await run(Fiber.interrupt(writer));
    await run(Fiber.join(reader));
    expect(calls).toEqual(["runtime read"]);
  });

  test("a closed link releases the gate of a holder on the runner", async () => {
    const { link, gates, remote } = await openGates();
    const calls: string[] = [];
    const held = Deferred.makeUnsafe<void>();
    Effect.runFork(
      Effect.scoped(
        remote
          .acquireWorktreeLifecycle(["/repo/tree"])
          .pipe(Effect.andThen(Deferred.succeed(held, undefined)), Effect.andThen(Effect.never)),
      ),
    );
    await run(Deferred.await(held));
    const reader = runnerRead(gates, calls);
    await Bun.sleep(20);
    expect(calls).toEqual([]);

    link.close();
    await run(Fiber.join(reader));
    expect(calls).toEqual(["runtime read"]);
  });
});
