import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../effect/host-errors";
import { selectedRunnerId } from "../../ports/runner-registry-port";
import type { ReportedCheckoutValues } from "../../ports/settings-config-port";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { createTestRunnerConnection } from "../../test-support/test-runner";
import { createRemoteFetchService } from "./remote-fetch-service";
import { createRunnerGitRefreshService } from "./runner-git-refresh-service";

const RUNNER_A = "00000000-0000-4000-8000-000000000011";
const RUNNER_B = "00000000-0000-4000-8000-000000000022";

const flushFibers = Effect.gen(function* () {
  for (let i = 0; i < 12; i += 1) {
    yield* Effect.yieldNow;
  }
});

const checkoutValue = (workspaceId: string, repoPath: string): ReportedCheckoutValues => ({
  repoPath,
  worktreeBasePath: null,
  defaultWorktreeBasePath: `/worktrees/${workspaceId}`,
  effectiveWorktreeBasePath: `/worktrees/${workspaceId}`,
});

const createHarness = (options?: {
  remotesByRepo?: Record<string, string[]>;
  listRemotes?: (
    repoPath: string,
  ) => Effect.Effect<Array<{ name: string; url: string }>, HostOperationError>;
  fetchRemote?: (repoPath: string, remote: string) => Effect.Effect<string, HostOperationError>;
  checkoutsByRunner?: Record<string, Map<string, ReportedCheckoutValues>>;
  bindings?: Array<{ runnerId: string; workspaceId: string }>;
}) => {
  const fetchCalls: Array<{ runnerId: string; repoPath: string; remote: string }> = [];
  const failures: string[] = [];
  const remotesByRepo = options?.remotesByRepo ?? {
    "/repos/a": ["origin"],
    "/repos/b": ["origin", "upstream"],
    "/repos/local": [],
  };
  const checkoutsByRunner = options?.checkoutsByRunner ?? {
    [RUNNER_A]: new Map([
      ["ws-a", checkoutValue("ws-a", "/repos/a")],
      ["ws-local", checkoutValue("ws-local", "/repos/local")],
    ]),
    [RUNNER_B]: new Map([["ws-b", checkoutValue("ws-b", "/repos/b")]]),
  };
  const bindings = options?.bindings ?? [
    { runnerId: RUNNER_A, workspaceId: "ws-a" },
    { runnerId: RUNNER_A, workspaceId: "ws-local" },
    { runnerId: RUNNER_B, workspaceId: "ws-b" },
  ];
  const runners = createTestRunnerRegistry(bindings, undefined, (runnerId) =>
    runnerId === RUNNER_A
      ? { displayName: "Laptop", kind: "embedded" }
      : { displayName: "Build Box", kind: "remote" },
  );
  let catalogReads = 0;
  const sharedByRunner = new Map<string, ReturnType<typeof createRemoteFetchService>>();
  const fetchServiceFor = (runnerId: string) => {
    let service = sharedByRunner.get(runnerId);
    if (!service) {
      service = createRemoteFetchService(
        createGitPortTestDouble({
          fetchRemote: (repoPath, remote) =>
            Effect.suspend(() => {
              fetchCalls.push({ runnerId, repoPath, remote });
              return options?.fetchRemote
                ? options.fetchRemote(repoPath, remote)
                : Effect.succeed(`Fetched ${remote}`);
            }),
        }),
      );
      sharedByRunner.set(runnerId, service);
    }
    return service;
  };
  const workspaces = [
    { workspaceId: "ws-a", workspaceName: "Alpha" },
    { workspaceId: "ws-local", workspaceName: "LocalOnly" },
    { workspaceId: "ws-b", workspaceName: "Beta" },
  ];
  const service = createRunnerGitRefreshService({
    runners,
    runnerSettings: {
      readValues: () =>
        Effect.gen(function* () {
          const runnerId = yield* selectedRunnerId;
          return {
            runnerId,
            checkouts: checkoutsByRunner[runnerId] ?? new Map(),
            runtimes: new Map(),
          };
        }),
    },
    git: {
      canonicalizePath: (repoPath) => Effect.succeed(repoPath),
      isGitRepository: () => Effect.succeed(true),
      listRemotes: (repoPath) =>
        options?.listRemotes
          ? options.listRemotes(repoPath)
          : Effect.succeed(
              (remotesByRepo[repoPath] ?? []).map((name) => ({ name, url: `url:${name}` })),
            ),
    },
    remoteFetch: {
      fetch: (input) =>
        Effect.gen(function* () {
          const runnerId = yield* selectedRunnerId;
          return yield* fetchServiceFor(runnerId).fetch(input);
        }),
    },
    settingsConfig: {
      readWorkspaceCatalogSnapshot: () =>
        Effect.sync(() => {
          catalogReads += 1;
          return {
            catalogRevision: 1,
            workspaceOrder: ["ws-a", "ws-local", "ws-b"],
            activeWorkspace: "ws-a",
            workspaces,
          };
        }),
    },
    logFailure: (message) =>
      Effect.sync(() => {
        failures.push(message);
      }),
  });
  return {
    runners,
    service,
    fetchCalls,
    failures,
    fetchServiceFor,
    catalogReads: () => catalogReads,
  };
};

const runWithClock = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())));

describe("runner Git ref refresh service", () => {
  test("refreshes linked repositories on connect, every five minutes online, and on reconnect", async () => {
    const { runners, service, fetchCalls, failures, catalogReads } = createHarness();

    await runWithClock(
      Effect.gen(function* () {
        yield* service.start();
        yield* flushFibers;
        // Both online runners refresh their linked repositories immediately; local-only repo is skipped.
        expect(fetchCalls).toEqual([
          { runnerId: RUNNER_A, repoPath: "/repos/a", remote: "origin" },
          { runnerId: RUNNER_B, repoPath: "/repos/b", remote: "origin" },
          { runnerId: RUNNER_B, repoPath: "/repos/b", remote: "upstream" },
        ]);

        // Before 5 minutes pass, no periodic refresh runs.
        yield* TestClock.adjust("4 minutes");
        yield* flushFibers;
        expect(fetchCalls).toHaveLength(3);

        // At 5 minutes, both online runners refresh again.
        yield* TestClock.adjust("1 minute");
        yield* flushFibers;
        expect(fetchCalls).toHaveLength(6);

        // Disconnect Runner B; advance 10 minutes: only Runner A refreshes.
        const connB = yield* runners.registry.resolve({ runnerId: RUNNER_B });
        yield* runners.detached(connB);
        yield* flushFibers;
        fetchCalls.length = 0;

        yield* TestClock.adjust("5 minutes");
        yield* flushFibers;
        expect(fetchCalls).toEqual([
          { runnerId: RUNNER_A, repoPath: "/repos/a", remote: "origin" },
        ]);

        // Reconnect Runner B within the 5-minute cache window -> forces an immediate refresh!
        fetchCalls.length = 0;
        const reconnectedB = createTestRunnerConnection(RUNNER_B);
        yield* runners.attach(reconnectedB, { appVersion: "1.0.0", platform: "darwin" });
        yield* runners.setStatus(reconnectedB, "online");
        yield* flushFibers;
        expect(fetchCalls).toEqual([
          { runnerId: RUNNER_B, repoPath: "/repos/b", remote: "origin" },
          { runnerId: RUNNER_B, repoPath: "/repos/b", remote: "upstream" },
        ]);

        yield* service.shutdown();
      }),
    );

    expect(failures).toEqual([]);
    // Steady-state refreshes never read the workspace catalog snapshot.
    expect(catalogReads()).toBe(0);
  });

  test("combines concurrent fetches for the same repository and remote through the shared fetch service", async () => {
    const release = Deferred.makeUnsafe<void>();
    const { service, fetchCalls, fetchServiceFor } = createHarness({
      bindings: [{ runnerId: RUNNER_A, workspaceId: "ws-a" }],
      fetchRemote: (_repoPath, remote) =>
        Deferred.await(release).pipe(Effect.as(`Fetched ${remote}`)),
    });

    await runWithClock(
      Effect.gen(function* () {
        yield* service.start();
        yield* flushFibers;
        expect(fetchCalls).toEqual([
          { runnerId: RUNNER_A, repoPath: "/repos/a", remote: "origin" },
        ]);

        // A concurrent forced fetch (e.g. a worktree start) shares the in-flight background fetch.
        const startFetch = yield* Effect.forkChild(
          fetchServiceFor(RUNNER_A).fetch({
            repoPath: "/repos/a",
            remote: "origin",
            force: true,
          }),
        );
        yield* flushFibers;
        expect(fetchCalls).toHaveLength(1);

        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.await(startFetch);
        expect(result._tag).toBe("Success");
        expect(fetchCalls).toHaveLength(1);

        yield* service.shutdown();
      }),
    );
  });

  test("does not skip the five-minute tick after a recent foreground fetch", async () => {
    const { service, fetchCalls, fetchServiceFor } = createHarness({
      bindings: [{ runnerId: RUNNER_A, workspaceId: "ws-a" }],
    });

    await runWithClock(
      Effect.gen(function* () {
        yield* service.start();
        yield* flushFibers;
        expect(fetchCalls).toHaveLength(1);

        // A foreground worktree fetch runs at minute 1 and updates the 5-minute freshness cache.
        yield* TestClock.adjust("1 minute");
        yield* flushFibers;
        yield* fetchServiceFor(RUNNER_A).fetch({
          repoPath: "/repos/a",
          remote: "origin",
          force: true,
        });
        expect(fetchCalls).toHaveLength(2);

        // At minute 5 (4 minutes after the foreground fetch), the scheduled refresh still runs.
        yield* TestClock.adjust("4 minutes");
        yield* flushFibers;
        expect(fetchCalls).toHaveLength(3);

        yield* service.shutdown();
      }),
    );
  });

  test("reports fetch failures without blocking other remotes or repositories", async () => {
    const { service, fetchCalls, failures } = createHarness({
      fetchRemote: (repoPath, remote) =>
        repoPath === "/repos/b" && remote === "origin"
          ? Effect.fail(
              new HostOperationError({
                operation: "git.fetch",
                message: "git fetch origin failed: fatal: Authentication failed",
              }),
            )
          : Effect.succeed(`Fetched ${remote}`),
    });

    await runWithClock(
      Effect.gen(function* () {
        yield* service.start();
        yield* flushFibers;
        yield* service.shutdown();
      }),
    );

    expect(fetchCalls).toContainEqual({
      runnerId: RUNNER_A,
      repoPath: "/repos/a",
      remote: "origin",
    });
    expect(fetchCalls).toContainEqual({
      runnerId: RUNNER_B,
      repoPath: "/repos/b",
      remote: "upstream",
    });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("Build Box");
    expect(failures[0]).toContain("Beta (/repos/b)");
    expect(failures[0]).toContain("remote origin");
    expect(failures[0]).toContain("Authentication failed");
  });

  test("waits for fibers interrupted on disconnect to settle during shutdown", async () => {
    const releaseCleanup = Deferred.makeUnsafe<void>();
    let cleanupFinished = false;
    const { runners, service } = createHarness({
      bindings: [{ runnerId: RUNNER_A, workspaceId: "ws-a" }],
      listRemotes: () =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Deferred.await(releaseCleanup).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  cleanupFinished = true;
                }),
              ),
            ),
          ),
        ),
    });

    await runWithClock(
      Effect.gen(function* () {
        yield* service.start();
        yield* flushFibers;

        // Disconnect removes the loop from activeLoops and interrupts its fiber.
        const connA = yield* runners.registry.resolve({ runnerId: RUNNER_A });
        yield* runners.detached(connA);
        yield* flushFibers;

        let shutdownDone = false;
        const shuttingDown = yield* Effect.forkChild(
          service.shutdown().pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                shutdownDone = true;
              }),
            ),
          ),
        );
        yield* flushFibers;
        expect(cleanupFinished).toBe(false);
        expect(shutdownDone).toBe(false);

        yield* Deferred.succeed(releaseCleanup, undefined);
        yield* Fiber.await(shuttingDown);
        expect(cleanupFinished).toBe(true);
        expect(shutdownDone).toBe(true);
      }),
    );
  });
});
