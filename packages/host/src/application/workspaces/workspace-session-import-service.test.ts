import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { createTestRunnerPorts } from "../../test-support/test-runner-ports";
import { afterEach, describe, expect, test } from "bun:test";
import {
  type GitTargetBranch,
  OPENCODE_RUNTIME_DESCRIPTOR,
  repoConfigSchema,
  type WorkspaceRecord,
  type WorkspaceSessionExternal,
} from "@openducktor/contracts";
import { workspaceSessionCatalog } from "../../test-support/workspace-session-ownership";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import type { RuntimeSessionImportRequest } from "@openducktor/core";
import { Deferred, Effect, Fiber } from "effect";
import { createSqliteTaskStoreHarness } from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createTestRuntimeAdmissionGate } from "../../test-support/runtime-admission-test-gate";
import {
  createAgentSessionRuntimeAdapterTestDouble,
  createGitPortTestDouble,
} from "../../test-support/service-test-doubles";
import { HostOperationError } from "../../effect/host-errors";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { createWorkspaceSessionImportService } from "./workspace-session-import-service";
import { serviceOnTestRunner } from "../../test-support/test-runner";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const failure = (message: string) => new HostOperationError({ operation: "test.import", message });
const setup = async () => {
  const database = await createSqliteTaskStoreHarness({ repoPath: "/repo" });
  cleanups.push(database.cleanup);
  const store = createSqliteWorkspaceSessionStore(database);
  const registry = createLiveSessionAdapterRegistry();
  const calls: string[] = [];
  const inspected: RuntimeSessionImportRequest[] = [];
  type ImportTestState = {
    failOpen: boolean;
    failSave: boolean;
    failRegistration: boolean;
    detached: boolean;
    rows: WorkspaceSessionExternal[];
    signal: AbortSignal | null;
    scannedScope: { runnerId: string; workspaceId: string } | null;
    readyRuntimeId: string;
    directoryErrors: Map<string, HostOperationError>;
    otherWorkspaces: WorkspaceRecord[];
    otherOwners: RuntimeSessionOwner[];
    /** Holds the save open until the test releases it. */
    saveGate: Deferred.Deferred<void> | null;
    defaultTargetBranch: GitTargetBranch;
  };
  const state: ImportTestState = {
    failOpen: false,
    failSave: false,
    failRegistration: false,
    detached: false,
    rows: [],
    signal: null,
    scannedScope: null,
    readyRuntimeId: "runtime-1",
    directoryErrors: new Map(),
    otherWorkspaces: [],
    otherOwners: [],
    saveGate: null,
    defaultTargetBranch: { remote: "origin", branch: "develop" },
  };
  const row = (id: string, directory = "/repo"): WorkspaceSessionExternal => ({
    externalSessionId: id,
    runtimeKind: "opencode",
    workingDirectory: directory,
    title: `Native ${id}`,
    updatedAt: 123,
  });
  const createAdapter = (runtimeId: string) =>
    createAgentSessionRuntimeAdapterTestDouble(
      { runtimeId, runtimeKind: "opencode", runtimeProfileId: "opencode" },
      {
        sessionImport: {
          scanSessions: ({ runnerId, workspaceId, signal }) => {
            state.signal = signal;
            state.scannedScope = { runnerId, workspaceId };
            let offset = 0;
            return {
              next: () =>
                Effect.sync(() => {
                  calls.push("scanSessions.next");
                  if (offset >= state.rows.length) return { done: true as const, value: undefined };
                  const value = state.rows.slice(offset, offset + 100);
                  offset += 100;
                  return { done: false as const, value };
                }),
            };
          },
          inspectSession: (ref) =>
            Effect.suspend(() => {
              calls.push("inspectSession");
              inspected.push(ref);
              if (state.failOpen) return Effect.fail(failure("opening source failed"));
              return Effect.succeed({
                metadata: {
                  ...row(ref.externalSessionId, ref.workingDirectory),
                  title: "Native title ".repeat(30),
                },
                selectedModel: null,
                attach: Effect.suspend(() => {
                  calls.push("attach");
                  return state.failRegistration
                    ? Effect.fail(failure("publication failed"))
                    : Effect.void;
                }),
              });
            }),
        },
      },
    );
  const adapter = createAdapter("runtime-1");
  await Effect.runPromise(registry.register(adapter));
  const lifecycle = createTaskSessionLifecycleCoordinator(createWorktreeGates());
  const admission = createTestRuntimeAdmissionGate();
  admission.open("opencode");
  const git = createGitPortTestDouble({
    canonicalizePath: (path) => {
      const error = state.directoryErrors.get(path);
      return error ? Effect.fail(error) : Effect.succeed(path === "/alias" ? "/tree" : path);
    },
    listWorktrees: () =>
      Effect.succeed([{ worktreePath: "/tree", branch: "feature", head: "abc", detached: false }]),
    isGitRepository: () => Effect.succeed(true),
    readCheckout: (path: string) => Effect.succeed({ root: path, commonDirectory: "/shared/.git" }),
    isRegisteredWorktree: (_repo, path) => Effect.succeed(path === "/tree"),
    getCurrentBranch: () =>
      Effect.succeed({ name: state.detached ? undefined : "feature", detached: state.detached }),
  });
  const service = serviceOnTestRunner(
    createWorkspaceSessionImportService({
      store: {
        ...store,
        // The database has no "other" workspace, so the double adds its owners to the one read.
        listRuntimeOwners: ({ ownershipScope, ...input }) =>
          store.listRuntimeOwners(input).pipe(
            Effect.map((owners) => {
              if (!ownershipScope?.workspaces.some(({ workspaceId }) => workspaceId === "other"))
                return owners;
              calls.push("owners:other");
              const other = state.otherOwners
                .filter(
                  (owner) =>
                    input.filter?.externalSessionIds === undefined ||
                    (owner.runtimeKind === input.filter.runtimeKind &&
                      input.filter.externalSessionIds.includes(owner.externalSessionId)),
                )
                .map((owner) => ({ ...owner, workspaceId: "other" }));
              return [...owners, ...other];
            }),
          ),
        importSession: (input) =>
          Effect.suspend(() => {
            calls.push("save");
            if (state.failSave) return Effect.fail(failure("save failed"));
            const gate = state.saveGate;
            return gate
              ? Deferred.await(gate).pipe(Effect.andThen(store.importSession(input)))
              : store.importSession(input);
          }),
      },
      settings: {
        ...savedRepoSettingsReads(() =>
          repoConfigSchema.parse({
            workspaceId: "fairnest",
            workspaceName: "Fairnest",
            environment: {},
            checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
            defaultTargetBranch: state.defaultTargetBranch,
          }),
        ),
        getWorkspaceCatalog: () =>
          Effect.sync(() => ({
            ...workspaceSessionCatalog({ workspaceId: "fairnest" }),
            closedWorkspaces: state.otherWorkspaces,
            incompleteRemovals: [],
          })),
      },
      runtime: {
        requireReady: () =>
          Effect.succeed({
            kind: "opencode",
            runtimeId: state.readyRuntimeId,
            runtimeRoute: { type: "local_http", endpoint: "http://localhost:1234" },
            startedAt: "2026-09-20T00:00:00Z",
            descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
          }),
      },
      git: git,
      checkoutReads: createTestRunnerPorts({ git: git }).checkoutReads,
      registry,
      lifecycle,
      runtimeAdmission: admission,
      publishUpdated: () =>
        Effect.sync(() => {
          calls.push("publish");
        }),
    }),
  );
  cleanups.push(() => Effect.runPromise(service.shutdown()));
  const list = {
    workspaceId: "fairnest",
    runtimeKind: "opencode" as const,
    runnerId: TEST_RUNNER_ID,
    catalogRequestId: crypto.randomUUID(),
    search: "",
    pageSize: 50,
  };
  const input = {
    workspaceId: "fairnest",
    runnerId: TEST_RUNNER_ID,
    catalogRequestId: list.catalogRequestId,
    runtimeKind: "opencode" as const,
    externalSessionId: "native",
    workingDirectory: "/repo",
  };
  /** Opens the live catalog that an import must come from. */
  const discover = async (rows: WorkspaceSessionExternal[] = [row("native")]) => {
    state.rows = rows;
    const result = await Effect.runPromise(service.list(list));
    calls.length = 0;
    return result;
  };
  /** Replaces the shared runtime of the kind with a new generation. */
  const restartRuntime = async (runtimeId: string) => {
    await Effect.runPromise(registry.remove(adapter.binding.runtimeId));
    const replacement = createAdapter(runtimeId);
    await Effect.runPromise(registry.register(replacement));
    state.readyRuntimeId = runtimeId;
    return replacement;
  };
  return {
    service,
    store,
    state,
    row,
    calls,
    inspected,
    input,
    list,
    registry,
    adapter,
    lifecycle,
    admission,
    discover,
    restartRuntime,
  };
};

describe("external workspace session import", () => {
  test("searches all metadata pages and retains only workspace roots", async () => {
    const h = await setup();
    h.state.rows = Array.from({ length: 3000 }, (_, index) =>
      h.row(`id-${index.toString().padStart(4, "0")}`),
    );
    h.state.rows.push(
      h.row("alias", "/alias"),
      h.row("other", "/other"),
      h.row("subdirectory", "/repo/src"),
    );
    const first = await Effect.runPromise(h.service.list(h.list));
    expect(first.sessions).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    const searched = await Effect.runPromise(
      h.service.list({ ...h.list, search: "NATIVE ID-2999" }),
    );
    expect(searched.sessions.map((row) => row.externalSessionId)).toEqual(["id-2999"]);
    const alias = await Effect.runPromise(h.service.list({ ...h.list, search: "/alias" }));
    expect(alias.sessions[0]?.workingDirectory).toBe("/alias");
    expect(
      (await Effect.runPromise(h.service.list({ ...h.list, search: "other" }))).sessions,
    ).toEqual([]);
    expect(h.state.scannedScope).toEqual({ runnerId: TEST_RUNNER_ID, workspaceId: "fairnest" });
    expect(h.calls).not.toContain("inspectSession");
    expect(h.calls.filter((call) => call === "scanSessions.next")).toHaveLength(32);
    await expect(
      Effect.runPromise(
        h.service.list({ ...h.list, search: "changed", cursor: first.nextCursor! }),
      ),
    ).rejects.toThrow("cursor");
    await Effect.runPromise(h.service.release(h.list));
    expect(h.state.signal?.aborted).toBe(true);
  });

  test.each(["ENOENT", "ENOTDIR"])(
    "excludes a known unavailable source directory (%s)",
    async (code) => {
      const h = await setup();
      h.state.rows = [h.row("available"), h.row("unavailable", "/missing")];
      h.state.directoryErrors.set(
        "/missing",
        new HostOperationError({
          operation: "git.canonicalizePath",
          message: "Source directory is unavailable",
          cause: Object.assign(new Error("Path does not exist"), { code }),
        }),
      );
      const result = await Effect.runPromise(h.service.list(h.list));
      expect(result.sessions.map((row) => row.externalSessionId)).toEqual(["available"]);
    },
  );

  test("excludes a missing registered worktree while keeping repository sessions", async () => {
    const h = await setup();
    h.state.rows = [h.row("available"), h.row("deleted-worktree", "/tree")];
    h.state.directoryErrors.set(
      "/tree",
      new HostOperationError({
        operation: "git.canonicalizePath",
        message: "Worktree directory no longer exists",
        cause: Object.assign(new Error("Missing worktree"), { code: "ENOENT" }),
      }),
    );
    const result = await Effect.runPromise(h.service.list(h.list));
    expect(result.sessions.map((row) => row.externalSessionId)).toEqual(["available"]);
  });

  test("fails discovery for unexpected directory lookup errors (EACCES)", async () => {
    const h = await setup();
    h.state.rows = [h.row("available"), h.row("unreadable", "/denied")];
    const cause = Object.assign(new Error("Directory lookup failed"), { code: "EACCES" });
    h.state.directoryErrors.set(
      "/denied",
      new HostOperationError({
        operation: "git.canonicalizePath",
        message: cause.message,
        cause,
      }),
    );
    await expect(Effect.runPromise(h.service.list(h.list))).rejects.toThrow(
      "Cannot check session directory '/denied': Directory lookup failed. Check directory access and retry discovery.",
    );
    // The catalog stays failed even when the search would only match an earlier valid row.
    await expect(
      Effect.runPromise(h.service.list({ ...h.list, search: "available" })),
    ).rejects.toThrow("Directory lookup failed");
    await Effect.runPromise(h.service.release(h.list));
    h.state.directoryErrors.clear();
    const retried = await Effect.runPromise(
      h.service.list({ ...h.list, catalogRequestId: crypto.randomUUID() }),
    );
    expect(retried.sessions.map((row) => row.externalSessionId)).toEqual(["available"]);
  });

  test("saves original metadata before live admission and deduplicates concurrent imports", async () => {
    const h = await setup();
    await h.discover();
    const [first, second] = await Promise.all([
      Effect.runPromise(h.service.importSession(h.input)),
      Effect.runPromise(h.service.importSession(h.input)),
    ]);
    expect(first.session.id).toBe(second.session.id);
    expect([first.created, second.created]).toEqual([true, false]);
    expect(first.session).toMatchObject({
      externalSessionId: "native",
      roleSnapshot: null,
      selectedModel: null,
      manualTitle: "Native title ".repeat(30),
      targetBranch: { remote: "origin", branch: "develop" },
    });
    expect(h.calls).toEqual(["inspectSession", "save", "attach", "publish"]);
    expect(h.inspected.map((request) => request.sessionScope)).toEqual([
      { kind: "repository", workspaceId: h.input.workspaceId },
    ]);
    await Effect.runPromise(
      h.store.archive({
        workspaceId: "fairnest",
        sessionId: first.session.id,
        archivedAt: 10,
      }),
    );
    await expect(Effect.runPromise(h.service.importSession(h.input))).rejects.toThrow(
      "archived session",
    );
  });

  test.each(["failOpen", "failSave"] as const)("does not admit or persist on %s", async (flag) => {
    const h = await setup();
    await h.discover();
    h.state[flag] = true;
    const inspect = h.adapter.sessionImport.inspectSession;
    h.adapter.sessionImport.inspectSession = (ref) =>
      inspect(ref).pipe(
        Effect.map((source) => ({
          ...source,
          dispose: Effect.sync(() => {
            h.calls.push("dispose");
          }),
        })),
      );
    await expect(Effect.runPromise(h.service.importSession(h.input))).rejects.toThrow();
    expect(await Effect.runPromise(h.store.listActive({ workspaceId: "fairnest" }))).toEqual([]);
    expect(h.calls).not.toContain("attach");
    expect(h.calls.includes("dispose")).toBe(flag === "failSave");
  });

  test("keeps the saved record after live publication fails", async () => {
    const h = await setup();
    await h.discover();
    h.state.failRegistration = true;
    const result = await Effect.runPromise(h.service.importSession(h.input));
    expect(result.openError).toContain("publication failed");
    expect((await Effect.runPromise(h.service.importSession(h.input))).session.id).toBe(
      result.session.id,
    );
    expect(h.calls.filter((call) => call === "save")).toHaveLength(1);
  });

  test("a restart waits for an import in progress, which attaches before the drain ends", async () => {
    const h = await setup();
    await h.discover();
    h.state.saveGate = Deferred.makeUnsafe<void>();
    const importing = Effect.runPromise(h.service.importSession(h.input));
    while (!h.calls.includes("save")) await Effect.runPromise(Effect.yieldNow);

    // A restart closes admission and drains admitted controls while the save is still open.
    h.admission.close("opencode", {
      state: "restarting",
      message: "The OpenCode runtime is restarting.",
      nextAction: "Wait for the restart to finish.",
    });
    const draining = Effect.runFork(h.admission.drain("opencode"));
    await Effect.runPromise(Effect.yieldNow);
    expect(draining.pollUnsafe()).toBeUndefined();
    await Effect.runPromise(Deferred.succeed(h.state.saveGate, undefined));
    await Effect.runPromise(Fiber.join(draining));

    const result = await importing;
    expect(result.created).toBe(true);
    expect(result.openError).toBeNull();
    expect(h.calls).toEqual(["inspectSession", "save", "attach", "publish"]);
  });

  test("a cancelled import fails with the reason of the lifecycle action", async () => {
    const h = await setup();
    await h.discover();
    h.state.saveGate = Deferred.makeUnsafe<void>();
    const importing = Effect.runPromise(h.service.importSession(h.input));
    while (!h.calls.includes("save")) await Effect.runPromise(Effect.yieldNow);

    await Effect.runPromise(h.admission.cancel("opencode", "The OpenCode runtime restarted."));

    await expect(importing).rejects.toThrow("The OpenCode runtime restarted.");
    expect(h.calls).not.toContain("attach");
  });

  test("imports a detached worktree and preserves its native alias", async () => {
    const h = await setup();
    await h.discover([h.row("native", "/alias")]);
    h.state.detached = true;
    const result = await Effect.runPromise(
      h.service.importSession({ ...h.input, workingDirectory: "/alias" }),
    );
    expect(result.session.executionTarget).toEqual({
      kind: "local_worktree",
      workingDirectory: "/alias",
      branchName: null,
      worktreeState: "present",
    });
  });

  test("a worktree import saves no target when the repository default is Tracked upstream", async () => {
    const h = await setup();
    await h.discover([h.row("native", "/alias")]);
    h.state.defaultTargetBranch = { branch: "@{upstream}" };
    const result = await Effect.runPromise(
      h.service.importSession({ ...h.input, workingDirectory: "/alias" }),
    );
    expect(result.session.executionTarget.kind).toBe("local_worktree");
    expect(result.session.targetBranch).toBeNull();
  });

  test("release interrupts an in-flight catalog without admitting a session", async () => {
    const h = await setup();
    const entered = Effect.runSync(Deferred.make<void>());
    h.adapter.sessionImport.scanSessions = ({ signal }) => {
      h.state.signal = signal;
      return {
        next: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      };
    };
    const fiber = Effect.runFork(h.service.list(h.list));
    await Effect.runPromise(Deferred.await(entered));
    await Effect.runPromise(h.service.release(h.list));
    expect((await Effect.runPromise(Fiber.await(fiber)))._tag).toBe("Failure");
    expect(h.state.signal?.aborted).toBe(true);
  });
});

test("import releases the directory guard before runtime admission acquires it exclusively", async () => {
  const h = await setup();
  await h.discover();
  const inspectSession = h.adapter.sessionImport.inspectSession;
  h.adapter.sessionImport.inspectSession = (ref) =>
    inspectSession(ref).pipe(
      Effect.map((source) => ({
        ...source,
        attach: Effect.gen(function* () {
          const exclusive = yield* Effect.forkChild(
            Effect.scoped(h.lifecycle.acquireWorktreeLifecycle([ref.workingDirectory])),
          );
          yield* Fiber.join(exclusive);
          return yield* source.attach;
        }).pipe(
          Effect.timeoutOrElse({
            duration: "1 second",
            orElse: () =>
              Effect.fail(failure("Admission deadlocked on the import directory guard")),
          }),
        ),
      })),
    );
  const imported = await Effect.runPromise(h.service.importSession(h.input));
  expect(imported.openError).toBeNull();
  expect(h.calls).toEqual(["inspectSession", "save", "attach", "publish"]);
});

test("returns the first import page without draining native history", async () => {
  const h = await setup();
  h.state.rows = Array.from({ length: 3000 }, (_, index) => h.row(`external-${index}`));
  const first = await Effect.runPromise(h.service.list(h.list));
  expect(first.sessions).toHaveLength(50);
  expect(h.calls.filter((call) => call === "scanSessions.next")).toHaveLength(1);
});

test("persists native model, profile and effort from the opened source", async () => {
  const h = await setup();
  await h.discover();
  const inspectSession = h.adapter.sessionImport.inspectSession;
  const selectedModel = {
    runtimeKind: "opencode" as const,
    runtimeProfileId: "opencode",
    providerId: "openai",
    modelId: "native-model",
    profileId: "plan",
    variant: "high",
  };
  h.adapter.sessionImport.inspectSession = (ref) =>
    inspectSession(ref).pipe(Effect.map((source) => ({ ...source, selectedModel })));
  const imported = await Effect.runPromise(h.service.importSession(h.input));
  expect(imported.session.selectedModel).toEqual(selectedModel);
});

describe("import admission from the live catalog", () => {
  const STALE_CATALOG = "This session list is no longer current. Reload sessions.";
  const RUNTIME_RESTARTED = "The runtime restarted. Reload sessions.";
  const expectNothingImported = async (h: Awaited<ReturnType<typeof setup>>) => {
    expect(h.calls).not.toContain("inspectSession");
    expect(h.calls).not.toContain("save");
    expect(await Effect.runPromise(h.store.listActive({ workspaceId: "fairnest" }))).toEqual([]);
  };

  test("rejects an import without a live catalog", async () => {
    const h = await setup();
    await expect(Effect.runPromise(h.service.importSession(h.input))).rejects.toThrow(
      STALE_CATALOG,
    );
    await expectNothingImported(h);
  });

  test("rejects a candidate that the catalog did not discover", async () => {
    const h = await setup();
    await h.discover([h.row("native"), h.row("outside", "/other")]);
    await expect(
      Effect.runPromise(h.service.importSession({ ...h.input, externalSessionId: "unknown" })),
    ).rejects.toThrow(STALE_CATALOG);
    // A row outside the workspace roots is filtered out of the catalog and cannot be imported.
    await expect(
      Effect.runPromise(
        h.service.importSession({
          ...h.input,
          externalSessionId: "outside",
          workingDirectory: "/other",
        }),
      ),
    ).rejects.toThrow(STALE_CATALOG);
    await expectNothingImported(h);
  });

  test("rejects an import after a released catalog", async () => {
    const h = await setup();
    await h.discover();
    await Effect.runPromise(h.service.release(h.list));
    await expect(Effect.runPromise(h.service.importSession(h.input))).rejects.toThrow(
      STALE_CATALOG,
    );
    await expectNothingImported(h);
  });

  test("rejects list and import after a runtime generation change", async () => {
    const h = await setup();
    await h.discover();
    const replacement = await h.restartRuntime("runtime-2");
    await expect(Effect.runPromise(h.service.list(h.list))).rejects.toThrow(RUNTIME_RESTARTED);
    await expect(Effect.runPromise(h.service.importSession(h.input))).rejects.toThrow(
      RUNTIME_RESTARTED,
    );
    await expectNothingImported(h);

    // A new catalog of the new generation admits the same conversation.
    const catalogRequestId = crypto.randomUUID();
    await Effect.runPromise(h.service.list({ ...h.list, catalogRequestId }));
    const imported = await Effect.runPromise(
      h.service.importSession({ ...h.input, catalogRequestId }),
    );
    expect(imported.created).toBe(true);
    expect(replacement.binding.runtimeId).toBe("runtime-2");
  });

  test("releaseRuntime keeps catalogs of the current generation and of other kinds", async () => {
    const h = await setup();
    await h.discover();
    await Effect.runPromise(h.service.releaseRuntime("opencode", "runtime-1", TEST_RUNNER_ID));
    await Effect.runPromise(h.service.releaseRuntime("codex", null, TEST_RUNNER_ID));
    expect(h.state.signal?.aborted).toBe(false);
    const imported = await Effect.runPromise(h.service.importSession(h.input));
    expect(imported.created).toBe(true);
  });

  test.each([
    ["another generation", "runtime-2"],
    ["every generation", null],
  ] as const)(
    "releaseRuntime for %s drops the catalog and rejects a later import",
    async (_label, runtimeId) => {
      const h = await setup();
      await h.discover();
      await Effect.runPromise(h.service.releaseRuntime("opencode", runtimeId, TEST_RUNNER_ID));
      expect(h.state.signal?.aborted).toBe(true);
      await expect(Effect.runPromise(h.service.importSession(h.input))).rejects.toThrow(
        STALE_CATALOG,
      );
      await expect(
        Effect.runPromise(h.service.list({ ...h.list, cursor: "stale-cursor" })),
      ).rejects.toThrow("This session catalog expired. Reload sessions.");
      await expectNothingImported(h);
    },
  );
  const otherWorkspace = (): WorkspaceRecord => ({
    workspaceId: "other",
    workspaceName: "Other",
    abbreviation: null,
    tileColor: null,
    isActive: false,
    checkouts: [
      {
        runnerId: TEST_RUNNER_ID,
        checkout: {
          repoPath: "/tree",
          hasConfig: true,
          configuredWorktreeBasePath: null,
          defaultWorktreeBasePath: null,
          effectiveWorktreeBasePath: null,
        },
      },
    ],
  });
  const ownedByOther: RuntimeSessionOwner = {
    runtimeKind: "opencode",
    runtimeProfileId: "opencode",
    externalSessionId: "native",
    kind: "workspace",
    sessionId: "other-session",
    archived: false,
    roleSnapshotId: null,
  };

  test("discovery hides a conversation that another workspace of the repository owns", async () => {
    const h = await setup();
    h.state.otherWorkspaces = [otherWorkspace()];
    h.state.otherOwners = [ownedByOther];
    h.state.rows = [h.row("native", "/tree"), h.row("free", "/tree")];

    const result = await Effect.runPromise(h.service.list(h.list));

    expect(result.sessions.map((session) => session.externalSessionId)).toEqual(["free"]);
    expect(h.calls).toContain("owners:other");
  });

  test("import rechecks owners in the other workspaces of the repository", async () => {
    const h = await setup();
    h.state.otherWorkspaces = [otherWorkspace()];
    await h.discover();
    h.state.otherOwners = [ownedByOther];

    await expect(Effect.runPromise(h.service.importSession(h.input))).rejects.toThrow(
      "This conversation belongs to workspace Other. Open it from that workspace.",
    );
    await expectNothingImported(h);
  });
});
