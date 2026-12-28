import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  parseCodexAppServerRequestResult,
  type CodexAppServerClientRequestMap,
  type CodexAppServerRequestMethod,
  type RuntimeInstanceSummary,
  type RuntimeKind,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createCodexDirectoryMatcher } from "../codex/codex-directory-identity";
import { createFilesystemAdapter } from "../filesystem/filesystem-adapter";
import {
  type CreateRuntimeSessionOperationsInput,
  createRuntimeSessionOperations,
} from "./runtime-session-operations";
import { codexThreadFixture } from "../../test-support/codex-thread-fixture";

const openCodeRuntime: RuntimeInstanceSummary = {
  kind: "opencode",
  runtimeId: "runtime-opencode",
  runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:4096" },
  startedAt: "2026-05-10T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
};

const createCodexRuntime = (
  overrides: Partial<RuntimeInstanceSummary> = {},
): RuntimeInstanceSummary => ({
  kind: "codex",
  runtimeId: "runtime-1",
  runtimeRoute: { type: "stdio", identity: "runtime-1" },
  startedAt: "2026-05-10T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.codex,
  ...overrides,
});

const codexResult = <Method extends CodexAppServerRequestMethod>(
  method: Method,
  value: CodexAppServerClientRequestMap[Method]["result"],
) => Effect.succeed(parseCodexAppServerRequestResult(method, value));

const codexThreadReadResult = (
  threadId: string,
  cwd: string,
  status: { type: "active"; activeFlags: [] } | { type: "idle" | "notLoaded" | "systemError" },
) =>
  codexResult("thread/read", {
    thread: codexThreadFixture({ id: threadId, status, cwd }),
  });

const sessionTarget = (runtimeKind: RuntimeKind, externalSessionId = "session-1") => ({
  runtimeKind,
  runtimeProfileId: runtimeKind,
  externalSessionId,
  workingDirectory: "/repo/worktree",
});

const unusedPort = (): never => {
  throw new Error("This test does not use this port.");
};

const createOperations = (operationsInput: Partial<CreateRuntimeSessionOperationsInput>) =>
  createRuntimeSessionOperations({
    directoriesMatch: createCodexDirectoryMatcher({ canonicalize: (path) => Effect.succeed(path) }),
    opencode: { stopSession: unusedPort, probeSessionStatus: unusedPort },
    codexAppServer: { request: unusedPort },
    claudeAgentSdk: { stopSession: unusedPort, probeSessionStatus: unusedPort },
    antigravity: { stopSession: unusedPort, probeSessionStatus: unusedPort },
    ...operationsInput,
  });

const stopSession = (
  runtime: RuntimeInstanceSummary,
  operationsInput: Partial<CreateRuntimeSessionOperationsInput> = {},
  externalSessionId = "session-1",
) =>
  Effect.runPromise(
    createOperations(operationsInput)[runtime.kind].stopSession(
      sessionTarget(runtime.kind, externalSessionId),
      runtime,
    ),
  );

const probeSession = (
  runtime: RuntimeInstanceSummary,
  runtimeKind: RuntimeKind,
  operationsInput: Partial<CreateRuntimeSessionOperationsInput> = {},
) =>
  Effect.runPromise(
    createOperations(operationsInput)[runtimeKind].probeSessionStatus(
      sessionTarget(runtimeKind),
      runtime,
    ),
  );

const claudeRuntime: RuntimeInstanceSummary = {
  kind: "claude",
  runtimeId: "runtime-claude",
  runtimeRoute: { type: "host_service", identity: "runtime-claude" },
  startedAt: "2026-07-17T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.claude,
};

describe("Claude runtime session operations", () => {
  test("routes Claude session stop and status probes through the Claude Agent SDK service", async () => {
    const stops: unknown[] = [];
    const probes: unknown[] = [];
    const claudeAgentSdk: CreateRuntimeSessionOperationsInput["claudeAgentSdk"] = {
      stopSession(input) {
        stops.push(input);
        return Effect.void;
      },
      probeSessionStatus(input) {
        probes.push(input);
        return Effect.succeed({ supported: true, hasLiveSession: true });
      },
    };

    await expect(stopSession(claudeRuntime, { claudeAgentSdk })).resolves.toBeUndefined();
    await expect(probeSession(claudeRuntime, "claude", { claudeAgentSdk })).resolves.toEqual({
      supported: true,
      hasLiveSession: true,
    });
    expect(stops).toEqual([sessionTarget("claude")]);
    expect(probes).toEqual([sessionTarget("claude")]);
  });
});

describe("OpenCode runtime session operations", () => {
  test("routes stop and status to the owned OpenCode connection", async () => {
    const stops: unknown[] = [];
    const probes: unknown[] = [];
    const opencode: CreateRuntimeSessionOperationsInput["opencode"] = {
      stopSession: (target, runtime) =>
        Effect.sync(() => {
          stops.push({ target, runtime });
        }),
      probeSessionStatus: (target, runtime) =>
        Effect.sync(() => {
          probes.push({ target, runtime });
          return { supported: true, hasLiveSession: true };
        }),
    };
    await stopSession(openCodeRuntime, { opencode });
    expect(await probeSession(openCodeRuntime, "opencode", { opencode })).toEqual({
      supported: true,
      hasLiveSession: true,
    });
    expect(stops).toEqual([{ target: sessionTarget("opencode"), runtime: openCodeRuntime }]);
    expect(probes).toEqual(stops);
  });
});

describe("Codex runtime session operations", () => {
  test("probes and interrupts an active Codex session through its worktree symlink", async () => {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), "odt-codex-stop-directory-"));
    const nativeDirectory = join(temporaryDirectory, "native-worktree");
    const savedDirectory = join(temporaryDirectory, "saved-worktree");
    await mkdir(nativeDirectory);
    await symlink(
      nativeDirectory,
      savedDirectory,
      process.platform === "win32" ? "junction" : "dir",
    );
    const nativeCwd = await realpath(nativeDirectory);
    const calls: unknown[] = [];
    const operations = createOperations({
      directoriesMatch: createCodexDirectoryMatcher(createFilesystemAdapter()),
      codexAppServer: {
        request(input) {
          calls.push(input);
          if (input.method === "thread/read") {
            return codexThreadReadResult("session-1", nativeCwd, {
              type: "active",
              activeFlags: [],
            });
          }
          if (input.method === "thread/turns/list") {
            return codexResult("thread/turns/list", {
              data: [
                {
                  id: "turn-1",
                  startedAt: 1_778_112_001,
                  completedAt: null,
                  durationMs: null,
                  error: null,
                  items: [],
                  itemsView: "summary",
                  status: "inProgress",
                },
              ],
              nextCursor: null,
              backwardsCursor: null,
            });
          }
          return codexResult("turn/interrupt", {});
        },
      },
    });
    const runtime = createCodexRuntime();
    const target = { ...sessionTarget("codex"), workingDirectory: savedDirectory };
    try {
      expect(await Effect.runPromise(operations.codex.probeSessionStatus(target, runtime))).toEqual(
        {
          supported: true,
          hasLiveSession: true,
        },
      );
      await Effect.runPromise(operations.codex.stopSession(target, runtime));
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
    expect(calls).toEqual([
      {
        runtimeId: "runtime-1",
        method: "thread/read",
        params: { threadId: "session-1", includeTurns: false },
      },
      {
        runtimeId: "runtime-1",
        method: "thread/read",
        params: { threadId: "session-1", includeTurns: false },
      },
      {
        runtimeId: "runtime-1",
        method: "thread/turns/list",
        params: {
          threadId: "session-1",
          limit: 20,
          sortDirection: "desc",
          itemsView: "summary",
        },
      },
      {
        runtimeId: "runtime-1",
        method: "turn/interrupt",
        params: { threadId: "session-1", turnId: "turn-1" },
      },
    ]);
  });

  test.each(["stopSession", "probeSessionStatus"] as const)(
    "rejects a wrong native thread before %s can inspect or interrupt it",
    async (operation) => {
      const calls: string[] = [];
      const operations = createOperations({
        codexAppServer: {
          request: (input) => {
            calls.push(input.method);
            return codexThreadReadResult("different-thread", "/repo/worktree", {
              type: "active",
              activeFlags: [],
            });
          },
        },
      });
      const failure = await Effect.runPromise(
        Effect.flip(operations.codex[operation](sessionTarget("codex"), createCodexRuntime())),
      );
      expect(failure).toMatchObject({
        _tag: "HostValidationError",
        field: "threadId",
        details: { threadId: "session-1", returnedThreadId: "different-thread" },
      });
      expect(calls).toEqual(["thread/read"]);
    },
  );

  test("does not interrupt a Codex thread in a different directory", async () => {
    const calls: string[] = [];
    const failure = await stopSession(createCodexRuntime(), {
      codexAppServer: {
        request: (input) => {
          calls.push(input.method);
          return codexThreadReadResult("session-1", "/repo/other-worktree", {
            type: "active",
            activeFlags: [],
          });
        },
      },
    }).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({
      _tag: "HostOperationError",
      operation: "codexSessionStop.requireExactThread",
    });
    expect(calls).toEqual(["thread/read"]);
  });

  test.each(["stopSession", "probeSessionStatus"] as const)(
    "reports failed directory resolution from %s without further native requests",
    async (operation) => {
      const resolutionFailure = new HostOperationError({
        operation: "filesystem.canonicalize",
        message: "Cannot read the worktree directory. Restore access and retry.",
      });
      const calls: string[] = [];
      const operations = createOperations({
        directoriesMatch: createCodexDirectoryMatcher({
          canonicalize: () => Effect.fail(resolutionFailure),
        }),
        codexAppServer: {
          request: (input) => {
            calls.push(input.method);
            return codexThreadReadResult("session-1", "/repo/native-worktree", {
              type: "active",
              activeFlags: [],
            });
          },
        },
      });
      const failure = await Effect.runPromise(
        Effect.flip(operations.codex[operation](sessionTarget("codex"), createCodexRuntime())),
      );
      expect(failure).toBe(resolutionFailure);
      expect(calls).toEqual(["thread/read"]);
    },
  );

  test.each([["idle" as const], ["systemError" as const]])(
    "treats Codex %s sessions as already stopped",
    async (statusType) => {
      const calls: unknown[] = [];
      await expect(
        stopSession(createCodexRuntime(), {
          codexAppServer: {
            request(input) {
              calls.push(input);
              return codexThreadReadResult("session-1", "/repo/worktree", { type: statusType });
            },
          },
        }),
      ).resolves.toBeUndefined();
      expect(calls).toEqual([
        {
          runtimeId: "runtime-1",
          method: "thread/read",
          params: { threadId: "session-1", includeTurns: false },
        },
      ]);
    },
  );

  test("completes active Codex stop when no active turn can be found", async () => {
    await expect(
      stopSession(createCodexRuntime(), {
        codexAppServer: {
          request(input) {
            if (input.method === "thread/read") {
              return codexThreadReadResult("session-1", "/repo/worktree", {
                type: "active",
                activeFlags: [],
              });
            }
            return codexResult("thread/turns/list", {
              data: [
                {
                  id: "turn-1",
                  startedAt: 1_778_112_001,
                  completedAt: 1_778_112_031,
                  durationMs: 30,
                  error: null,
                  items: [],
                  itemsView: "summary",
                  status: "completed",
                },
              ],
              nextCursor: null,
              backwardsCursor: null,
            });
          },
        },
      }),
    ).resolves.toBeUndefined();
  });

  test("fails Codex stop without a Codex runtime route", async () => {
    await expect(
      stopSession(
        createCodexRuntime({
          runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:4096" },
        }),
        {
          codexAppServer: {
            request() {
              return codexResult("turn/interrupt", {});
            },
          },
        },
      ),
    ).rejects.toThrow("Codex app-server operations require a stdio runtime route.");
  });
});
