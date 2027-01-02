import { createSessionFoldersTestDouble } from "../../test-support/session-folders";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";
import {
  isRuntimeProfileConfiguredAndEnabled,
  knownRuntimeKindValues,
  type RuntimeKind,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { UsageIndexFigures } from "../../domain/usage/usage-report";
import { createUsagePricer } from "../../domain/usage/usage-pricing";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createUsageReportService } from "../../application/usage/usage-report-service";
import type { UsageIndexPort, UsageSourceLocation } from "../../ports/usage-index-port";
import { createTestRuntimeProfileService } from "../../test-support/runtime-profile-test-support";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createUsageIndexQueue } from "./usage-index-queue";
import { createUsageCheckMemo, createUsageIndexReader } from "./usage-index-read";
import { createUsageIndexStore, type UsageIndexStore } from "./usage-index-store";
import { createUsageParsePool, type UsageParsePool } from "./usage-parse-pool";
import { readCodexSessions } from "./usage-source-sessions";
import type {
  UsageIndexReadInput,
  UsageIndexReply,
  UsageParseJob,
  UsageParseReply,
  UsageParseRun,
} from "./usage-worker-protocol";
import { createTestWorktreeBases } from "../../test-support/worktree-bases";

const DAY = 24 * 60 * 60 * 1000;

type Runtimes = readonly (typeof knownRuntimeKindValues)[number][];

const testSourceFor = (
  directory: string,
  runtimeKind: RuntimeKind,
  id: string = runtimeKind,
  name: string = runtimeKind,
): UsageSourceLocation => {
  switch (runtimeKind) {
    case "claude":
      return {
        id,
        runtimeKind,
        runtimeProfileNames: [name],
        projectsDirectory: path.join(directory, "claude", "projects"),
      };
    case "codex":
      return {
        id,
        runtimeKind,
        runtimeProfileNames: [name],
        sessionDirectories: [path.join(directory, "codex", "sessions")],
      };
    case "opencode":
      return {
        id,
        runtimeKind,
        runtimeProfileNames: [name],
        directory: path.join(directory, "opencode"),
        databaseFile: null,
      };
    case "antigravity":
      return {
        id,
        runtimeKind,
        runtimeProfileNames: [name],
        conversationsDirectory: path.join(directory, "antigravity"),
      };
  }
};

const testSources = (directory: string, runtimes: Runtimes): UsageSourceLocation[] =>
  runtimes.map((kind) => testSourceFor(directory, kind));

const testSourcesForProfiles = (
  directory: string,
  profiles: readonly RuntimeProfileSettings[],
): UsageSourceLocation[] =>
  profiles
    .filter(isRuntimeProfileConfiguredAndEnabled)
    .map((profile) => testSourceFor(directory, profile.runtimeKind, profile.id, profile.name));

const emptyPricing = () => ({ pricer: createUsagePricer({}), updatedAtMs: null, failure: null });

const createRecordingPool = ({
  onJob,
  respectCancel = false,
}: {
  onJob?: (job: UsageParseJob) => void;
  respectCancel?: boolean;
} = {}) => {
  const parsedJobs: UsageParseJob[] = [];
  const pool: UsageParsePool = {
    run: ({ jobs, commit, isCancelled }) =>
      Effect.forEach(
        jobs,
        (job, index) => {
          if (respectCancel && isCancelled()) return Effect.void;
          parsedJobs.push(job);
          onJob?.(job);
          return commit(index, job, {
            mode: "replace",
            units: [],
            resume: null,
            parserState: null,
            issue: null,
          });
        },
        { discard: true },
      ),
    stop: () => {},
  };
  return { pool, parsedJobs };
};

const createTestUsageReportService = ({
  directory,
  index,
  config,
  readWorkspaceCatalogSnapshot,
}: {
  directory: string;
  index: UsageIndexPort;
  config: ReturnType<typeof createDefaultGlobalConfig>;
  readWorkspaceCatalogSnapshot?: () => Effect.Effect<{
    catalogRevision: number;
    workspaceOrder: string[];
    workspaces: [];
  }>;
}) =>
  createUsageReportService({
    sessionFolders: createSessionFoldersTestDouble(),
    index,
    runtimeProfileService: createTestRuntimeProfileService({
      readAgentRuntimes: () => config.agentRuntimes,
    }),
    settingsConfig: {
      readWorkspaceCatalogSnapshot:
        readWorkspaceCatalogSnapshot ??
        (() =>
          Effect.succeed({
            catalogRevision: 1,
            workspaceOrder: [],
            workspaces: [],
          })),
    },
    worktreeBases: createTestWorktreeBases({
      defaultWorktreeBasePath: () => path.join(directory, "worktrees"),
      resolveConfiguredPath: (value) => value,
      join: path.join,
    }),
    taskOwnership: { listTaskDirectoriesForWorktreeOwnership: () => Effect.succeed([]) },
    now: () => Date.parse("2026-11-22T12:00:00Z"),
  });

const check = (
  checkedAtMs: number,
  sourceIds: readonly string[],
  sinceMs: number | null,
  stopped = false,
) => ({
  discovery: {
    sources: [],
    unreadablePaths: [],
    withoutHistorySources: [],
    unreadableSources: [],
  },
  checkedAtMs,
  scope: { sourceIds, sinceMs },
  stopped,
});

describe("createUsageCheckMemo", () => {
  test("reuses a recent check for fewer sources or a later range start", () => {
    let now = 0;
    const checks = createUsageCheckMemo(() => now);
    const reusable = (sourceIds: readonly string[], sinceMs: number | null) =>
      checks.reusable({ sourceIds, sinceMs });
    checks.record(check(0, ["claude", "codex"], 30 * DAY));
    now = 60_000;
    expect(reusable(["codex"], 40 * DAY)?.checkedAtMs).toBe(0);
    // Another source, or an earlier start, needs a check of its own.
    expect(reusable(["opencode"], 40 * DAY)).toBeNull();
    expect(reusable(["codex"], 10 * DAY)).toBeNull();
    expect(reusable(["codex"], null)).toBeNull();
    now = 5 * 60_000;
    expect(reusable(["codex"], 40 * DAY)).toBeNull();
  });

  test("reuses any range once a check covered all history, and never a stopped check", () => {
    const checks = createUsageCheckMemo(() => 1_000);
    checks.record(check(0, knownRuntimeKindValues, null, true));
    expect(checks.reusable({ sourceIds: ["codex"], sinceMs: null })).toBeNull();
    checks.record(check(0, knownRuntimeKindValues, null));
    expect(checks.reusable({ sourceIds: ["codex"], sinceMs: 10 * DAY })?.checkedAtMs).toBe(0);
  });

  test("needs a catch-up after a read of a range or of one source, until a check covers the target sources", () => {
    const checks = createUsageCheckMemo(() => 1_000);
    const enabled = ["claude", "codex"];
    expect(checks.needsCatchUp({ sourceIds: enabled, sinceMs: null }, enabled)).toBe(false);
    expect(checks.needsCatchUp({ sourceIds: enabled, sinceMs: DAY }, enabled)).toBe(true);
    expect(checks.needsCatchUp({ sourceIds: ["codex"], sinceMs: null }, enabled)).toBe(true);
    // A stopped check does not count.
    checks.record(check(0, enabled, null, true));
    expect(checks.needsCatchUp({ sourceIds: ["codex"], sinceMs: DAY }, enabled)).toBe(true);
    checks.record(check(0, enabled, null));
    expect(checks.needsCatchUp({ sourceIds: ["codex"], sinceMs: DAY }, enabled)).toBe(false);
    // Enabling another source later requires a check for the new source.
    expect(
      checks.needsCatchUp({ sourceIds: ["claude", "codex", "opencode"], sinceMs: DAY }, [
        "claude",
        "codex",
        "opencode",
      ]),
    ).toBe(true);
    checks.record(check(100, ["claude", "codex", "opencode"], DAY));
    expect(checks.reusable({ sourceIds: ["opencode"], sinceMs: null })).toBeNull();
    expect(checks.reusable({ sourceIds: ["codex"], sinceMs: null })?.checkedAtMs).toBe(100);
  });
});

describe("createUsageIndexReader", () => {
  let directory = "";
  let store: UsageIndexStore;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "odt-usage-read-"));
    store = createUsageIndexStore(path.join(directory, "usage-index.sqlite"));
  });

  afterEach(async () => {
    await Effect.runPromise(store.close());
    await removeTestDirectory(directory);
  });

  test("keeps no check of a read whose transaction fails", async () => {
    // The sources sync, then the report fails, so the transaction rolls back.
    // SAFETY: the wrapper passes every option of `read` and replaces only `report`, so it keeps
    // the generic signature of `read`.
    const failing: UsageIndexStore = {
      ...store,
      read: ((options) =>
        store.read({
          ...options,
          report: () => Effect.fail("report failed"),
        })) as UsageIndexStore["read"],
    };
    const reader = createUsageIndexReader({ store: failing, pool: createUsageParsePool([]) });
    const input: UsageIndexReadInput = {
      timeZone: "UTC",
      runtimes: knownRuntimeKindValues,
      enabledRuntimes: knownRuntimeKindValues,
      sourceIds: knownRuntimeKindValues,
      enabledSourceIds: knownRuntimeKindValues,
      enabledSources: testSources(directory, knownRuntimeKindValues),
      range: { start: null, end: "2026-11-22" },
      workspaces: [],
      refresh: false,
      separateFolders: [],
    };
    const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };

    const read = reader.read({
      input,
      pricing,
      first: true,
      isCancelled: () => false,
      onProgress: () => {},
    });
    const failure: unknown = await Effect.runPromise(Effect.flip(read));
    expect(failure).toBe("report failed");
    // A check of all history would make every later read reuse it and skip the catch-up.
    expect(
      reader.needsCatchUp({
        ...input,
        runtimes: ["codex"],
        sourceIds: ["codex"],
        range: { start: "2026-11-01", end: "2026-11-22" },
      }),
    ).toBe(true);
  });

  test("never discovers or parses disabled runtimes during first reads or catch-up", async () => {
    const claudeProject = path.join(directory, "claude", "projects", "-repo");
    const codexRollouts = path.join(directory, "codex", "sessions", "2026", "11", "20");
    await mkdir(claudeProject, { recursive: true });
    await mkdir(codexRollouts, { recursive: true });
    await writeFile(path.join(claudeProject, "session.jsonl"), "{}\n");
    await writeFile(path.join(codexRollouts, "rollout-2026-11-20.jsonl"), "{}\n");

    const { pool, parsedJobs } = createRecordingPool();
    const reader = createUsageIndexReader({ store, pool });
    const pricing = emptyPricing();
    const input: UsageIndexReadInput = {
      timeZone: "UTC",
      runtimes: ["claude"],
      enabledRuntimes: ["claude"],
      sourceIds: ["claude"],
      enabledSourceIds: ["claude"],
      enabledSources: testSources(directory, ["claude"]),
      range: { start: "2026-11-01", end: "2026-11-22" },
      workspaces: [],
      refresh: false,
      separateFolders: [],
    };

    const firstRead = await Effect.runPromise(
      reader.read({
        input,
        pricing,
        first: true,
        isCancelled: () => false,
        onProgress: () => {},
      }),
    );
    expect(parsedJobs.map((job) => job.runtime)).toEqual(["claude"]);
    expect(firstRead.kind).toBe("figures");
    if (firstRead.kind === "figures") {
      expect(firstRead.figures.withoutHistorySources).toEqual([]);
    }
    expect(reader.needsCatchUp(input)).toBe(false);

    parsedJobs.length = 0;
    await Effect.runPromise(
      reader.catchUp({
        input,
        pricing,
        isStopped: () => false,
      }),
    );
    expect(parsedJobs).toEqual([]);
  });

  const prepareSources = async (runtimes: Runtimes): Promise<UsageIndexReadInput> => {
    const claudeProject = path.join(directory, "claude", "projects", "-repo");
    const opencodeDir = path.join(directory, "opencode");
    await mkdir(claudeProject, { recursive: true });
    await mkdir(opencodeDir, { recursive: true });
    await writeFile(path.join(claudeProject, "session.jsonl"), "{}\n");
    await writeFile(path.join(opencodeDir, "opencode.db"), "stub");

    return {
      timeZone: "UTC",
      runtimes,
      enabledRuntimes: runtimes,
      sourceIds: runtimes,
      enabledSourceIds: runtimes,
      enabledSources: testSources(directory, runtimes),
      range: { start: "2026-11-01", end: "2026-11-22" },
      workspaces: [],
      refresh: false,
      separateFolders: [],
    };
  };

  const holdRatesBeforeDiscovery = (phase: "first read" | "catch-up") => {
    const { pool, parsedJobs } = createRecordingPool();
    const reader = createUsageIndexReader({ store, pool });
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const idle = Promise.withResolvers<void>();
    const result = Promise.withResolvers<UsageIndexFigures>();
    const replies: UsageIndexReply[] = [];
    let calls = 0;
    const queue = createUsageIndexQueue({
      index: reader,
      rates: {
        current: () =>
          Effect.suspend(() => {
            calls++;
            if (phase === "catch-up" && calls === 1) return Effect.succeed(emptyPricing());
            waiting.resolve();
            return Effect.promise(() => release.promise).pipe(Effect.as(emptyPricing()));
          }),
      },
      reply: (reply) => {
        if (reply.kind !== "progress") replies.push(reply);
        if (reply.kind === "result") result.resolve(reply.result);
        if (reply.kind === "error") result.reject(new Error(reply.message));
        if (reply.kind === "idle") idle.resolve();
      },
    });
    const finish = async () => {
      release.resolve();
      await idle.promise;
      expect(parsedJobs).toEqual([]);
    };
    return {
      reader,
      queue,
      parsedJobs,
      waiting: waiting.promise,
      result: result.promise,
      replies,
      finish,
    };
  };

  test("retires the first read before discovery when all runtimes are disabled", async () => {
    const { queue, waiting, finish, replies } = holdRatesBeforeDiscovery("first read");
    queue.read(1, await prepareSources(["claude", "opencode"]));
    await waiting;
    queue.setEnabledRuntimes([]);
    await finish();
    expect(replies).toEqual([{ kind: "retired", requestId: 1 }, { kind: "idle" }]);
  });

  test("dispatches no catch-up jobs after all runtimes are disabled", async () => {
    const { reader, queue, parsedJobs, waiting, result, finish } =
      holdRatesBeforeDiscovery("catch-up");
    // A later read of Claude leaves the new OpenCode source for catch-up.
    await Effect.runPromise(
      reader.read({
        input: await prepareSources(["claude"]),
        pricing: emptyPricing(),
        first: true,
        isCancelled: () => false,
        onProgress: () => {},
      }),
    );
    expect(parsedJobs.map((job) => job.runtime)).toEqual(["claude"]);
    parsedJobs.length = 0;

    const config = createDefaultGlobalConfig();
    for (const kind of ["claude", "opencode"] as const) {
      config.agentRuntimes[kind].enabled = true;
      config.agentRuntimes[kind].executablePath = "/bin/" + kind;
    }
    const syncEnabledRuntimes: UsageIndexPort["setEnabledRuntimes"] = (kinds, ids) =>
      Effect.sync(() => queue.setEnabledRuntimes(kinds, ids));
    const service = createTestUsageReportService({
      directory,
      config,
      index: {
        resolveSources: (profiles) => Effect.succeed(testSourcesForProfiles(directory, profiles)),
        beginReadScope: () => ({
          syncEnabledRuntimes,
          read: (input) =>
            Effect.promise(() => {
              queue.read(1, input);
              return result;
            }),
        }),
        setEnabledRuntimes: syncEnabledRuntimes,
        shutdown: () => Effect.void,
      },
    });
    const report = {
      range: { start: "2026-10-24", end: "2026-11-22" },
      timeZone: "UTC",
      granularity: "day",
    } as const;
    await Effect.runPromise(service.read({ ...report, runtime: "claude", refresh: true }));
    await waiting;
    config.agentRuntimes.claude.enabled = false;
    config.agentRuntimes.opencode.enabled = false;
    const empty = await Effect.runPromise(service.read({ ...report, runtime: null }));
    expect(empty.coverage).toEqual([]);
    await finish();
  });

  test("commits a first read whose caller left, and builds no figures for it", async () => {
    const input = await prepareSources(["claude"]);
    const { pool, parsedJobs } = createRecordingPool({ respectCancel: true });
    const reader = createUsageIndexReader({ store, pool });
    const read = (isCancelled: () => boolean) =>
      Effect.runPromise(
        reader.read({
          input,
          pricing: emptyPricing(),
          first: true,
          isCancelled,
          onProgress: () => {},
        }),
      );
    expect(await read(() => true)).toEqual({ kind: "cancelled" });
    const parsed = parsedJobs.length;
    expect(parsed).toBeGreaterThan(0);
    expect((await read(() => false)).kind).toBe("figures");
    expect(parsedJobs).toHaveLength(parsed);
  });

  test("stops a first read without recording a check when retired mid-parse", async () => {
    const input = await prepareSources(["claude", "opencode"]);
    let retired = false;
    const { pool, parsedJobs } = createRecordingPool({
      respectCancel: true,
      onJob: () => {
        retired = true;
      },
    });
    const reader = createUsageIndexReader({ store, pool });
    const pricing = emptyPricing();

    const progressPhases: string[] = [];
    const result = await Effect.runPromise(
      reader.read({
        input,
        pricing,
        first: true,
        isCancelled: () => false,
        isRetired: () => retired,
        onProgress: (event) => {
          progressPhases.push(event.phase);
        },
      }),
    );

    expect(result).toEqual({ kind: "retired" });
    expect(parsedJobs).toHaveLength(1);
    expect(progressPhases).not.toContain("summarizing");
    expect(reader.needsCatchUp(input)).toBe(true);
  });

  test("re-checks global config after workspace folders and returns empty when runtimes were disabled", async () => {
    const config = createDefaultGlobalConfig();
    config.agentRuntimes.opencode.enabled = true;
    config.agentRuntimes.opencode.executablePath = "/bin/opencode";
    let indexReads = 0;
    const catalogGate = Promise.withResolvers<void>();
    const catalogStarted = Promise.withResolvers<void>();
    const service = createTestUsageReportService({
      directory,
      config,
      index: {
        resolveSources: (profiles) => Effect.succeed(testSourcesForProfiles(directory, profiles)),
        beginReadScope: () => ({
          syncEnabledRuntimes: () => Effect.void,
          read: () =>
            Effect.sync(() => {
              indexReads += 1;
              throw new Error("index.read should not be called");
            }),
        }),
        setEnabledRuntimes: () => Effect.void,
        shutdown: () => Effect.void,
      },
      readWorkspaceCatalogSnapshot: () =>
        Effect.suspend(() => {
          catalogStarted.resolve();
          return Effect.promise(() => catalogGate.promise).pipe(
            Effect.as({
              catalogRevision: 1,
              workspaceOrder: [],
              workspaces: [],
            }),
          );
        }),
    });

    const reportPromise = Effect.runPromise(
      service.read({
        range: { start: "2026-10-24", end: "2026-11-22" },
        timeZone: "UTC",
        granularity: "day",
        runtime: null,
      }),
    );
    await catalogStarted.promise;
    config.agentRuntimes.opencode.enabled = false;
    catalogGate.resolve();

    const report = await reportPromise;
    expect(indexReads).toBe(0);
    expect(report.coverage).toEqual([]);
  });

  test("stops opening new Codex rollout heads once retired", async () => {
    const fixturePath = path.join(import.meta.dir, "fixtures", "codex-records.jsonl");
    let openedPaths = 0;
    let stopped = false;
    const reportedIndexes: number[] = [];
    const jobs: UsageParseJob[] = Array.from({ length: 12 }, (_, index) => ({
      runtime: "codex",
      usageSourceId: "codex-default",
      format: "jsonl",
      get path() {
        openedPaths += 1;
        return fixturePath;
      },
      fingerprint: { size: 100, modifiedAtMs: index, fileId: `file-${index}` },
      previous: null,
    }));

    await Effect.runPromise(
      readCodexSessions(
        jobs,
        (jobIndex) => {
          reportedIndexes.push(jobIndex);
          stopped = true;
        },
        () => stopped,
      ),
    );

    expect(openedPaths).toBeLessThanOrEqual(8);
    expect(reportedIndexes).toHaveLength(1);
    expect(reportedIndexes[0]).toBeLessThan(8);

    openedPaths = 0;
    await Effect.runPromise(
      readCodexSessions(
        jobs,
        () => {
          throw new Error("should not report when already stopped");
        },
        () => true,
      ),
    );
    expect(openedPaths).toBe(0);
  });

  test("does not record a complete check when a runtime is disabled and re-enabled mid-parse", async () => {
    const claudeProject = path.join(directory, "claude", "projects", "-repo");
    await mkdir(claudeProject, { recursive: true });
    for (let i = 1; i <= 4; i++) {
      await writeFile(path.join(claudeProject, `session-${i}.jsonl`), "{}\n");
    }

    const { port1, port2 } = new MessageChannel();
    const claimedPaths: string[] = [];
    let openFirstJob = () => {};
    const firstJobGate = new Promise<void>((resolve) => (openFirstJob = resolve));
    let onFirstJob = () => {};
    const firstJobClaimed = new Promise<void>((resolve) => (onFirstJob = resolve));
    port2.on("message", (run: UsageParseRun) => {
      void (async () => {
        const shared = new Int32Array(run.claims);
        const send = (reply: UsageParseReply) => port2.postMessage(reply);
        while (Atomics.load(shared, 1) === 0) {
          const index = Atomics.add(shared, 0, 1);
          const claimed = run.jobs[index];
          if (!claimed) break;
          claimedPaths.push(claimed.path);
          if (claimedPaths.length === 1) {
            onFirstJob();
            await firstJobGate;
          }
          send({
            kind: "result",
            runId: run.runId,
            jobId: index,
            result: { mode: "replace", units: [], resume: null, parserState: null, issue: null },
          });
        }
        send({ kind: "idle", runId: run.runId });
      })();
    });

    try {
      const reader = createUsageIndexReader({ store, pool: createUsageParsePool([port1]) });
      const pricing = emptyPricing();
      const replies: UsageIndexReply[] = [];
      let onIdle = () => {};
      const nextIdle = () => new Promise<void>((resolve) => (onIdle = resolve));
      const queue = createUsageIndexQueue({
        index: reader,
        rates: { current: () => Effect.succeed(pricing) },
        reply: (message) => {
          replies.push(message);
          if (message.kind === "idle") onIdle();
        },
      });
      const readInput: UsageIndexReadInput = {
        timeZone: "UTC",
        runtimes: ["claude"],
        enabledRuntimes: ["claude"],
        sourceIds: ["claude"],
        enabledSourceIds: ["claude"],
        enabledSources: testSources(directory, ["claude"]),
        range: { start: "2026-11-01", end: "2026-11-22" },
        workspaces: [],
        refresh: false,
        separateFolders: [],
      };

      const firstIdle = nextIdle();
      queue.read(1, readInput);
      await firstJobClaimed;
      const progressCountBeforeRetirement = replies.filter(
        (reply) => reply.kind === "progress",
      ).length;
      // Disable then re-enable Claude while the first job is in flight.
      queue.setEnabledRuntimes([]);
      queue.setEnabledRuntimes(["claude"]);
      openFirstJob();
      await firstIdle;

      expect(claimedPaths).toHaveLength(1);
      expect(replies.filter((reply) => reply.kind === "progress")).toHaveLength(
        progressCountBeforeRetirement,
      );
      expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
        { kind: "retired", requestId: 1 },
        { kind: "idle" },
      ]);

      // A new read must not reuse a check from the retired partial read; it parses the remaining 3.
      claimedPaths.length = 0;
      const secondIdle = nextIdle();
      queue.read(2, readInput);
      await secondIdle;

      expect(claimedPaths).toHaveLength(3);
      expect(replies.some((reply) => reply.kind === "result" && reply.requestId === 2)).toBe(true);
    } finally {
      port1.close();
      port2.close();
    }
  });
});
