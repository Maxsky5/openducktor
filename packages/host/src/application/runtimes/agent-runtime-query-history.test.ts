import { createLocalRuntimeQueryService as createAgentRuntimeQueryService } from "../../test-support/local-runtime-query-service";
import { createMachinePathsTestDouble } from "../../test-support/worktree-bases";
import { afterEach, expect, test } from "bun:test";
import type { AgentSessionTurnSessionKey } from "../../ports/agent-session-turn-store-port";
import { createMemoryAgentSessionTurnStore } from "../../ports/agent-session-turn-store.test-support";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeInstanceSummary } from "@openducktor/contracts";
import { Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createWorktreeFileAdapter } from "../../adapters/filesystem/worktree-file-adapter";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import type { RuntimeQueryError } from "../../ports/runtime-query-error";
import { unexpectedRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../test-support/service-test-doubles";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { readHistoryTurns, withHistoryTurnReads } from "./session-history-turn-reads";
import { createRuntimeQueryAdapters } from "./runtime-query-adapters";
import { createDeniedToolPartRecords } from "../agent-sessions/denied-tool-part-records";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const temporaryRoots: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const historyHarness = async (
  rootKind: "default" | "configured" | "legacy" | "outside" = "default",
) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "runtime-query-history-")));
  temporaryRoots.push(root);
  const repoPath = path.join(root, "repo");
  await mkdir(repoPath);
  const filesystem = {
    canonicalize: (inputPath: string) =>
      Effect.tryPromise({
        try: () => realpath(inputPath),
        catch: (cause) => toHostOperationError(cause, "test.canonicalize"),
      }),
  };
  const paths = createMachinePathsTestDouble({
    defaultWorktreeBasePath: (workspaceId) => path.join(root, "worktrees", workspaceId),
    defaultRepoWorktreeBasePath: () => path.join(root, "legacy-worktrees"),
    resolveConfiguredPath: (inputPath) => inputPath,
  });
  const managedRoot =
    rootKind === "legacy"
      ? paths.defaultRepoWorktreeBasePath(repoPath)
      : rootKind === "default"
        ? paths.defaultWorktreeBasePath("workspace")
        : path.join(root, rootKind);
  const workingDirectory = path.join(managedRoot, "task");
  await mkdir(workingDirectory, { recursive: true });
  const input = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace",
    runtimeKind: "codex",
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
    workingDirectory,
    externalSessionId: "saved-session",
    sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
  } as const;
  const runtime: RuntimeInstanceSummary = {
    runtimeId: "runtime-1",
    kind: "codex",
    runtimeRoute: { type: "host_service", identity: "runtime-1" },
    startedAt: "2026-09-12T10:00:00.000Z",
    descriptor: RUNTIME_DESCRIPTORS_BY_KIND.codex,
  };
  const calls: unknown[] = [];
  const adapterRegistry = createLiveSessionAdapterRegistry();
  await Effect.runPromise(
    adapterRegistry.register(
      createAgentSessionRuntimeAdapterTestDouble(
        { runtimeKind: "codex", runtimeProfileId: "codex", runtimeId: runtime.runtimeId },
        {
          readSnapshot: (ref) => Effect.succeed({ type: "missing", ref }),
          queries: {
            ...unexpectedRuntimeQueries,
            resolveSessionParent: () => Effect.succeed(null),
            loadSessionHistory: (request) =>
              Effect.sync(() => {
                calls.push(request);
                return [];
              }),
          },
        },
      ),
    ),
  );
  const dependencies = {
    adapters: createRuntimeQueryAdapters({
      adapterRegistry,
      deniedToolParts: createDeniedToolPartRecords(),
    }),
    runtimeRegistry: { requireReady: () => Effect.succeed(runtime) },
    gitPort: {
      canonicalizePath: filesystem.canonicalize,
      isGitRepository: () => Effect.succeed(true),
      readCheckout: (path: string) =>
        Effect.succeed({ root: path, commonDirectory: `${path}/.git` }),
      isRegisteredWorktree: () => Effect.succeed(false),
    },
    filesystem,
    paths,
    repoConfig: repoConfigFixture({
      workspaceId: "workspace",
      workspaceName: "Workspace",
      checkouts: [
        {
          runnerId: TEST_RUNNER_ID,
          checkout: {
            repoPath,
            worktreeBasePath: rootKind === "configured" ? managedRoot : undefined,
          },
        },
      ],
    }),
    taskReader: {
      getTaskMetadata: ({ taskId }: { taskId: string }) =>
        Effect.succeed({
          artifacts: {},
          agentSessions:
            taskId === "task"
              ? [
                  {
                    runnerId: TEST_RUNNER_ID,
                    externalSessionId: input.externalSessionId,
                    runtimeKind: input.runtimeKind,
                    workingDirectory,
                    role: "build" as const,
                    startedAt: runtime.startedAt,
                    selectedModel: null,
                  },
                ]
              : [],
        }),
    },
    worktreeGates: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
    worktreeFiles: createWorktreeFileAdapter(),
    sessionTurns: createMemoryAgentSessionTurnStore().store,
  };
  return {
    root,
    repoPath,
    managedRoot,
    input,
    dependencies,
    calls,
    service: createAgentRuntimeQueryService(dependencies),
  };
};

test("runtime and subagent history share saved turns only for the same request and runtime", async () => {
  const { input, dependencies } = await historyHarness();
  const reads: string[] = [];
  const sessionTurns = {
    listTurns: (session: AgentSessionTurnSessionKey) =>
      Effect.suspend(() => {
        reads.push(session.runtimeKind);
        return dependencies.sessionTurns.listTurns(session);
      }),
  };
  const service = createAgentRuntimeQueryService({ ...dependencies, sessionTurns });
  const reopen = Effect.gen(function* () {
    yield* service.loadSessionHistory(input);
    const saved = yield* readHistoryTurns(sessionTurns, input).pipe(withHistoryTurnReads);
    const other = yield* readHistoryTurns(sessionTurns, { ...input, runtimeKind: "claude" });
    return { saved, other };
  }).pipe(withHistoryTurnReads);

  expect(await Effect.runPromise(reopen)).toEqual({ saved: [], other: [] });
  const turn = {
    runnerId: input.runnerId,
    runtimeKind: input.runtimeKind,
    externalSessionId: input.externalSessionId,
    userMessageId: "prompt",
    userMessageHash: "hash",
    startedAt: "2026-12-01T10:00:00Z",
  };
  await Effect.runPromise(
    dependencies.sessionTurns.recordTurnStart({
      ...turn,
      workspaceId: input.workspaceId,
    }),
  );
  expect(await Effect.runPromise(reopen)).toEqual({ saved: [turn], other: [] });
  expect(reads).toEqual(["codex", "claude", "codex", "claude"]);
});

for (const rootKind of ["default", "configured", "legacy"] as const) {
  test(`reads owned history after removal of the ${rootKind} worktree root`, async () => {
    const h = await historyHarness(rootKind);
    await rm(h.managedRoot, { recursive: true });
    expect(await Effect.runPromise(h.service.loadSessionHistory(h.input))).toEqual([]);
    expect(h.calls).toEqual([h.input]);
  });
}

test("checks task, role, session, and directory ownership before reading removed-worktree history", async () => {
  const h = await historyHarness();
  await rm(h.managedRoot, { recursive: true });
  for (const request of [
    { ...h.input, externalSessionId: "unowned-session" },
    { ...h.input, sessionScope: { ...h.input.sessionScope, taskId: "other-task" } },
    { ...h.input, sessionScope: { ...h.input.sessionScope, role: "qa" as const } },
    { ...h.input, workingDirectory: path.join(h.managedRoot, "other-task") },
    { ...h.input, sessionScope: undefined },
  ]) {
    const failure = await Effect.runPromise(Effect.flip(h.service.loadSessionHistory(request)));
    expect(failure.failure.code).toBe("scope_mismatch");
  }
  expect(h.calls).toEqual([]);
});

test("rejects a recorded session outside the managed worktree roots", async () => {
  const h = await historyHarness("outside");
  await rm(h.managedRoot, { recursive: true });
  const failure = await Effect.runPromise(Effect.flip(h.service.loadSessionHistory(h.input)));
  expect(failure.failure.code).toBe("scope_mismatch");
  expect(h.calls).toEqual([]);
});

test("rejects a symlink in the removed session directory", async () => {
  const h = await historyHarness();
  await rm(h.input.workingDirectory, { recursive: true });
  await symlink(path.join(h.root, "missing-external-directory"), h.input.workingDirectory);
  const failure = await Effect.runPromise(Effect.flip(h.service.loadSessionHistory(h.input)));
  expect(failure.failure.code).toBe("scope_mismatch");
  expect(h.calls).toEqual([]);
});

test("keeps file search, session diff, file status, and todos strict after worktree removal", async () => {
  const h = await historyHarness();
  await rm(h.input.workingDirectory, { recursive: true });
  const queries: Effect.Effect<unknown, RuntimeQueryError>[] = [
    h.service.searchFiles({ ...h.input, query: "src" }),
    h.service.loadSessionDiff(h.input),
    h.service.loadFileStatus(h.input),
    h.service.loadSessionTodos(h.input),
  ];
  for (const query of queries) {
    const failure = await Effect.runPromise(Effect.flip(query));
    expect(failure.failure.code).toBe("scope_mismatch");
  }
  expect(h.calls).toEqual([]);
});

for (const code of ["EACCES", "EIO", "ENOTDIR"]) {
  test(`preserves ${code} when reading a recorded session directory`, async () => {
    const h = await historyHarness();
    const error = new HostOperationError({
      operation: "filesystem.canonicalize",
      message: "Cannot resolve the session directory",
      cause: Object.assign(new Error(code), { code }),
    });
    const service = createAgentRuntimeQueryService({
      ...h.dependencies,
      filesystem: {
        canonicalize: (inputPath) =>
          inputPath === h.input.workingDirectory
            ? Effect.fail(error)
            : h.dependencies.filesystem.canonicalize(inputPath),
      },
    });
    const failure = await Effect.runPromise(Effect.flip(service.loadSessionHistory(h.input)));
    expect(failure.failure.code).toBe("scope_mismatch");
    expect(failure.cause).toBe(error);
    expect(h.calls).toEqual([]);
  });
}

test("propagates path resolution failures from the managed worktree root", async () => {
  const h = await historyHarness();
  await rm(h.managedRoot, { recursive: true });
  const error = new HostOperationError({
    operation: "worktreeFile.resolvePathWithinRoot",
    message: "Cannot resolve the managed worktree root",
    cause: Object.assign(new Error("Access denied"), { code: "EACCES" }),
  });
  const service = createAgentRuntimeQueryService({
    ...h.dependencies,
    worktreeFiles: { resolvePathWithinRoot: () => Effect.fail(error) },
  });
  const failure = await Effect.runPromise(Effect.flip(service.loadSessionHistory(h.input)));
  expect(failure.failure.code).toBe("scope_mismatch");
  expect(failure.cause).toBe(error);
  expect(h.calls).toEqual([]);
});

test("rejects removed-worktree history when the repository is also missing", async () => {
  const h = await historyHarness();
  await rm(h.input.workingDirectory, { recursive: true });
  await rm(h.repoPath, { recursive: true });
  const failure = await Effect.runPromise(Effect.flip(h.service.loadSessionHistory(h.input)));
  expect(failure.failure.code).toBe("scope_mismatch");
  expect(h.calls).toEqual([]);
});
