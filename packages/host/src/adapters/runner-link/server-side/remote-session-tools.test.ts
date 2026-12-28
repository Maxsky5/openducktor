import { runnerFailure } from "../../../application/runners/runner-failure";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { afterEach, describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { createFilesystemAdapter } from "../../filesystem/filesystem-adapter";
import { createLiveSessionAdapterRegistry } from "../../agent-sessions/live-session-adapter-registry";
import { createAgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import { createDeniedToolPartRecords } from "../../../application/agent-sessions/denied-tool-part-records";
import { createRuntimeQueryAdapters } from "../../../application/runtimes/runtime-query-adapters";
import {
  HostOperationError,
  HostResourceError,
  HostValidationError,
} from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import type { RuntimeSessionImportPort } from "../../../ports/runtime-session-import-port";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createInMemoryProcessStartAdmission } from "../../../test-support/in-memory-process-start-admission";
import { unbatchedPublications } from "../../../test-support/live-publication-test-double";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import { createRunnerSessionToolsTestDouble } from "../../../test-support/runner-machine-test-ports";
import { createTestRuntimeAdmissionGate } from "../../../test-support/runtime-admission-test-gate";
import {
  createAgentSessionRuntimeAdapterTestDouble,
  createClaudeSessionMetadataTestDouble,
} from "../../../test-support/service-test-doubles";
import {
  createRemoteClaudeSessionMetadata,
  createRemoteRuntimeAdmission,
  createRemoteSessionImportAdapters,
} from "./remote-session-tools";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

type LiveOverrides = Parameters<typeof testRunnerLiveDeps>[0];

const binding = {
  runtimeId: "runtime-1",
  runtimeKind: "codex" as const,
  runtimeProfileId: "codex",
};
const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo", runtimeKind: "codex" as const };

/**
 * A runner core with a real adapter registry and runtime admission gate. The server serves the
 * workspace config of a checkout at `/repo`.
 */
const openRunner = async (
  overrides: Partial<LiveOverrides> = {},
  machine: Parameters<typeof openRunnerCoreLink>[0] = {},
) => {
  const registry = createLiveSessionAdapterRegistry();
  const gate = createTestRuntimeAdmissionGate();
  const live = createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    runtimeAdmission: gate,
    adapterRegistry: registry,
    publish: () => {},
    faultLog: () => Effect.void,
  });
  const resolveSessionProfileId = () => Effect.succeed(null);
  const link = await openRunnerCoreLink(
    {
      filesystem: { ...createFilesystemAdapter(), canonicalize: (path) => Effect.succeed(path) },
      store: createRunnerStoreTestPorts({
        checkouts: createWorkspaceCheckoutsTestDouble([
          { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
        ]),
      }),
      ...machine,
    },
    () =>
      testRunnerLiveDeps({
        live,
        resolveSessionProfileId,
        adapterRegistry: registry,
        runtimeAdmission: gate,
        queryAdapters: createRuntimeQueryAdapters({
          adapterRegistry: registry,
          deniedToolParts: createDeniedToolPartRecords(),
          resolveSessionProfileId,
        }),
        ...overrides,
      }),
    {
      "settings.agentRuntimesRead": () => Effect.succeed({}),
      "settings.repoConfigRead": () =>
        Effect.succeed(
          repoConfigFixture({
            checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
          }),
        ),
    },
  );
  links.push(link);
  return { link, registry, gate, live };
};

describe("runtime admission holds", () => {
  test("fails while the profile admits nothing, and runs the work of an open profile", async () => {
    const { link, gate } = await openRunner();
    const admission = createRemoteRuntimeAdmission(link.runner);

    const closed = await run(Effect.flip(admission.admit("codex", Effect.succeed("work"))));
    expect(closed).toBeInstanceOf(HostResourceError);
    expect(closed.message).toContain("The codex runtime profile is not ready yet.");

    gate.open("codex");
    expect(await run(admission.admit("codex", Effect.succeed("work")))).toBe("work");
    await run(gate.drain("codex"));
  });

  test("a drain waits for the server work of a hold", async () => {
    const { link, gate } = await openRunner();
    gate.open("codex");
    const admission = createRemoteRuntimeAdmission(link.runner);
    const started = Effect.runSync(Deferred.make<void>());
    const finish = Effect.runSync(Deferred.make<void>());
    const work = Effect.runFork(
      admission.admit(
        "codex",
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(finish)),
          Effect.as("done"),
        ),
      ),
    );
    await run(Deferred.await(started));

    const drain = Effect.runFork(gate.drain("codex"));
    await Bun.sleep(20);
    expect(drain.pollUnsafe()).toBeUndefined();

    await run(Deferred.succeed(finish, undefined));
    expect(await run(Fiber.join(work))).toBe("done");
    await run(Fiber.join(drain));
  });

  test("a cancel interrupts the server work, fails it with the reason, and waits for it", async () => {
    const { link, gate } = await openRunner();
    gate.open("codex");
    const admission = createRemoteRuntimeAdmission(link.runner);
    const started = Effect.runSync(Deferred.make<void>());
    let interrupted = false;
    const work = Effect.runFork(
      Effect.flip(
        admission.admit(
          "codex",
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sleep("10 millis").pipe(
                Effect.andThen(Effect.sync(() => (interrupted = true))),
              ),
            ),
          ),
        ),
      ),
    );
    await run(Deferred.await(started));

    await run(gate.cancel("codex", "The Codex runtime restarted."));

    expect(interrupted).toBe(true);
    const failure = await run(Fiber.join(work));
    expect(failure).toBeInstanceOf(HostResourceError);
    expect(failure.message).toBe("The Codex runtime restarted.");
  });

  /** Starts server work under an admission that lasts until the test ends it. */
  const holdAdmission = async () => {
    const { link, gate } = await openRunner();
    gate.open("codex");
    const started = Deferred.makeUnsafe<void>();
    const work = Effect.runFork(
      createRemoteRuntimeAdmission(link.runner).admit(
        "codex",
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      ),
    );
    await run(Deferred.await(started));
    const drain = Effect.runFork(gate.drain("codex"));
    await Bun.sleep(20);
    expect(drain.pollUnsafe()).toBeUndefined();
    return { link, work, drain };
  };

  test("an interrupted server work ends its admission on the runner", async () => {
    const { work, drain } = await holdAdmission();

    await run(Fiber.interrupt(work));

    await run(Fiber.join(drain));
  });

  test("a closed link ends the admission on the runner and fails the server work", async () => {
    const { link, work, drain } = await holdAdmission();

    link.close();

    await run(Fiber.join(drain));
    const failure = await run(Effect.flip(Fiber.join(work)));
    expect(failure).toBeInstanceOf(HostResourceError);
  });
});

describe("session import reads", () => {
  const row = {
    externalSessionId: "thread-1",
    runtimeKind: "codex" as const,
    workingDirectory: "/repo",
    title: "First",
    updatedAt: 1,
  };
  const rows = [row];
  const request = {
    ...scope,
    externalSessionId: "thread-1",
    workingDirectory: "/repo",
    sessionScope: { kind: "repository" as const, workspaceId: "repo" },
  };

  const importAdapter = (
    runtimeId: string,
    attached: string[],
    signals: AbortSignal[],
    disposed: string[] = [],
  ) =>
    createAgentSessionRuntimeAdapterTestDouble(
      { ...binding, runtimeId },
      {
        sessionImport: {
          scanSessions: ({ signal }): ReturnType<RuntimeSessionImportPort["scanSessions"]> => {
            signals.push(signal);
            const batches = [rows];
            return {
              next: () =>
                Effect.sync(() => {
                  const value = batches.shift();
                  return value === undefined
                    ? { done: true, value: undefined }
                    : { done: false, value };
                }),
            };
          },
          inspectSession: () =>
            Effect.succeed({
              metadata: row,
              selectedModel: null,
              dispose: Effect.sync(() => {
                disposed.push(runtimeId);
              }),
              attach: Effect.sync(() => {
                attached.push(runtimeId);
              }),
            }),
        },
      },
    );

  test("scans, reads, and attaches a native conversation on the runner", async () => {
    const { link, registry, live } = await openRunner();
    const attached: string[] = [];
    const signals: AbortSignal[] = [];
    await run(registry.register(importAdapter("runtime-1", attached, signals)));
    const adapters = createRemoteSessionImportAdapters(link.runner);

    const adapter = await run(adapters.resolveForScope({ ...scope, runtimeProfileId: "codex" }));
    expect(adapter.binding).toEqual(binding);
    const scan = adapter.sessionImport.scanSessions({
      ...scope,
      signal: new AbortController().signal,
    });
    expect(await run(scan.next())).toEqual({ done: false, value: rows });
    expect(await run(scan.next())).toEqual({ done: true, value: undefined });
    await run(scan.close?.() ?? Effect.void);
    expect(signals[0]?.aborted).toBe(true);

    const source = await run(adapter.sessionImport.inspectSession(request));
    expect(source).toMatchObject({ metadata: row, selectedModel: null });
    expect(live.sessionActivations.get(request)).toBeUndefined();
    await run(source.attach);
    expect(live.sessionActivations.get(request)?.profileId).toBe("codex");
    expect(attached).toEqual(["runtime-1"]);
    const again = await run(Effect.flip(source.attach));
    expect(again).toBeInstanceOf(HostValidationError);
  });

  test("losing the runner during cleanup preserves an attached import and ends the scan", async () => {
    const { link, registry } = await openRunner();
    const attached: string[] = [];
    const disposed: string[] = [];
    await run(registry.register(importAdapter("runtime-1", attached, [], disposed)));
    let disconnected = false;
    const adapter = await run(
      createRemoteSessionImportAdapters({
        ...link.runner,
        invoke: (name, input, options) =>
          disconnected
            ? Effect.fail(runnerFailure(scope.runnerId, "runner_offline"))
            : link.runner.invoke(name, input, options),
      }).resolveForScope({ ...scope, runtimeProfileId: "codex" }),
    );
    const scan = adapter.sessionImport.scanSessions({
      ...scope,
      signal: new AbortController().signal,
    });
    await run(scan.next());
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const source = yield* Effect.acquireRelease(
            adapter.sessionImport.inspectSession(request),
            (value) => value.dispose ?? Effect.void,
          );
          yield* source.attach;
          disconnected = true;
          yield* scan.close?.() ?? Effect.void;
        }),
      ),
    );
    expect(attached).toEqual(["runtime-1"]);
    expect(disposed).toEqual(["runtime-1"]);
  });

  test("releases an abandoned inspection before the server retries the import", async () => {
    const { link, registry } = await openRunner();
    const disposed: string[] = [];
    const attached: string[] = [];
    await run(registry.register(importAdapter("runtime-1", attached, [], disposed)));
    const adapter = await run(
      createRemoteSessionImportAdapters(link.runner).resolveForScope({
        ...scope,
        runtimeProfileId: "codex",
      }),
    );
    const first = await run(adapter.sessionImport.inspectSession(request));
    await run(first.dispose ?? Effect.void);
    expect(disposed).toEqual(["runtime-1"]);
    expect(await run(Effect.flip(first.attach))).toBeInstanceOf(HostValidationError);
    const retry = await run(adapter.sessionImport.inspectSession(request));
    await run(retry.attach);
    await run(retry.dispose ?? Effect.void);
    expect(attached).toEqual(["runtime-1"]);
    expect(disposed).toEqual(["runtime-1", "runtime-1"]);
  });

  test("fails a read of a runtime that restarted", async () => {
    const { link, registry } = await openRunner();
    await run(registry.register(importAdapter("runtime-1", [], [])));
    const adapter = await run(
      createRemoteSessionImportAdapters(link.runner).resolveForScope({
        ...scope,
        runtimeProfileId: "codex",
      }),
    );
    await run(registry.remove("runtime-1"));
    await run(registry.register(importAdapter("runtime-2", [], [])));

    const failure = await run(Effect.flip(adapter.sessionImport.inspectSession(request)));
    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure.message).toBe("The runtime restarted. Reload sessions.");
  });
});

describe("Claude session metadata", () => {
  test("reads each session on the runner and keeps the failure of one read", async () => {
    const { link } = await openRunner(
      {},
      {
        sessionTools: createRunnerSessionToolsTestDouble({
          claudeSessionMetadata: createClaudeSessionMetadataTestDouble((id) =>
            id === "broken"
              ? Effect.fail(
                  new HostOperationError({
                    operation: "claude.session.metadata.readWorkingDirectory",
                    message: "Cannot read metadata for Claude session 'broken'.",
                  }),
                )
              : Effect.succeed(id === "none" ? null : "/repo"),
          ),
        }),
      },
    );

    const reads = await run(
      createRemoteClaudeSessionMetadata(link.runner).readWorkingDirectories([
        "ok",
        "none",
        "broken",
      ]),
    );

    expect(reads.get("ok")).toEqual({ kind: "read", directory: "/repo" });
    expect(reads.get("none")).toEqual({ kind: "read", directory: null });
    const broken = reads.get("broken");
    expect(broken?.kind === "failed" && broken.error.message).toBe(
      "Cannot read metadata for Claude session 'broken'.",
    );
  });
});
