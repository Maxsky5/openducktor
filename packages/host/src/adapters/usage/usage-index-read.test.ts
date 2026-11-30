import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";
import { knownRuntimeKindValues } from "@openducktor/contracts";
import { Effect } from "effect";
import { createUsagePricer } from "../../domain/usage/usage-pricing";
import type { UsageIndexFigures } from "../../domain/usage/usage-report";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createUsageReportService } from "../../application/usage/usage-report-service";
import { HostOperationError } from "../../effect/host-errors";
import type { UsageIndexPort } from "../../ports/usage-index-port";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createUsageIndexQueue } from "./usage-index-queue";
import { createUsageCheckMemo, createUsageIndexReader } from "./usage-index-read";
import { createUsageIndexStore, type UsageIndexStore } from "./usage-index-store";
import type { UsageLocations } from "./usage-locations";
import { createUsageParsePool, type UsageParsePool } from "./usage-parse-pool";
import { createUsageRuntimeSettingsGate } from "./usage-runtime-settings";
import { readCodexSessions } from "./usage-source-sessions";
import type {
  UsageIndexReadInput,
  UsageIndexReply,
  UsageParseJob,
  UsageParseReply,
  UsageParseRun,
} from "./usage-worker-protocol";

const DAY = 24 * 60 * 60 * 1000;

type Runtimes = readonly (typeof knownRuntimeKindValues)[number][];

/** Bridges a real worker queue into `UsageIndexPort` with the host runtime-settings gate. */
const createQueueIndexPort = (
  queue: ReturnType<typeof createUsageIndexQueue>,
  locations: UsageLocations,
  pending: Map<
    number,
    { resolve: (value: UsageIndexFigures) => void; reject?: (e: Error) => void }
  >,
): UsageIndexPort => {
  const gate = createUsageRuntimeSettingsGate();
  let nextRequestId = 1;
  return {
    beginReadScope: () => {
      const observedVersion = gate.snapshotVersion();
      return {
        syncEnabledRuntimes: (runtimes) =>
          Effect.sync(() => {
            const updated = gate.syncObserved(observedVersion, runtimes);
            if (updated) queue.setEnabledRuntimes(updated);
          }),
        read: (readInput) =>
          Effect.tryPromise({
            try: () => {
              const admission = gate.admitRead(observedVersion, readInput);
              if (admission.kind === "rejected") {
                return Promise.reject(
                  new Error("Enabled runtimes changed during the usage read. Select Retry."),
                );
              }
              if (admission.updatedRuntimes) queue.setEnabledRuntimes(admission.updatedRuntimes);
              return new Promise<UsageIndexFigures>((resolve, reject) => {
                const requestId = nextRequestId++;
                pending.set(requestId, { resolve, reject });
                queue.read(requestId, { ...readInput, locations });
              });
            },
            catch: (cause) =>
              new HostOperationError({
                operation: "usage.index.read",
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          }),
      };
    },
    setEnabledRuntimes: (runtimes) =>
      Effect.sync(() => {
        const updated = gate.applyLocalUpdate(runtimes);
        if (updated) queue.setEnabledRuntimes(updated);
      }),
    shutdown: () => Effect.void,
  };
};

const check = (
  checkedAtMs: number,
  runtimes: Runtimes,
  sinceMs: number | null,
  stopped = false,
) => ({
  discovery: { sources: [], unreadablePaths: [], withoutHistory: [], unreadableRuntimes: [] },
  checkedAtMs,
  scope: { runtimes, sinceMs },
  stopped,
});

describe("createUsageCheckMemo", () => {
  test("reuses a recent check for fewer runtimes or a later range start", () => {
    let now = 0;
    const checks = createUsageCheckMemo(() => now);
    const reusable = (runtimes: Runtimes, sinceMs: number | null) =>
      checks.reusable({ runtimes, sinceMs });
    checks.record(check(0, ["claude", "codex"], 30 * DAY));
    now = 60_000;
    expect(reusable(["codex"], 40 * DAY)?.checkedAtMs).toBe(0);
    // Another runtime, or an earlier start, needs a check of its own.
    expect(reusable(["opencode"], 40 * DAY)).toBeNull();
    expect(reusable(["codex"], 10 * DAY)).toBeNull();
    expect(reusable(["codex"], null)).toBeNull();
    now = 5 * 60_000;
    expect(reusable(["codex"], 40 * DAY)).toBeNull();
  });

  test("reuses any range once a check covered all history, and never a stopped check", () => {
    const checks = createUsageCheckMemo(() => 1_000);
    checks.record(check(0, knownRuntimeKindValues, null, true));
    expect(checks.reusable({ runtimes: ["codex"], sinceMs: null })).toBeNull();
    checks.record(check(0, knownRuntimeKindValues, null));
    expect(checks.reusable({ runtimes: ["codex"], sinceMs: 10 * DAY })?.checkedAtMs).toBe(0);
  });

  test("needs a catch-up after a read of a range or of one runtime, until a check covers the target runtimes", () => {
    const checks = createUsageCheckMemo(() => 1_000);
    const enabled: Runtimes = ["claude", "codex"];
    expect(checks.needsCatchUp({ runtimes: enabled, sinceMs: null }, enabled)).toBe(false);
    expect(checks.needsCatchUp({ runtimes: enabled, sinceMs: DAY }, enabled)).toBe(true);
    expect(checks.needsCatchUp({ runtimes: ["codex"], sinceMs: null }, enabled)).toBe(true);
    // A stopped check does not count.
    checks.record(check(0, enabled, null, true));
    expect(checks.needsCatchUp({ runtimes: ["codex"], sinceMs: DAY }, enabled)).toBe(true);
    checks.record(check(0, enabled, null));
    expect(checks.needsCatchUp({ runtimes: ["codex"], sinceMs: DAY }, enabled)).toBe(false);
    // Enabling another runtime later requires a check for the new runtime.
    expect(
      checks.needsCatchUp({ runtimes: ["claude", "codex", "opencode"], sinceMs: DAY }, [
        "claude",
        "codex",
        "opencode",
      ]),
    ).toBe(true);
    checks.record(check(100, ["claude", "codex", "opencode"], DAY));
    expect(checks.reusable({ runtimes: ["opencode"], sinceMs: null })).toBeNull();
    expect(checks.reusable({ runtimes: ["codex"], sinceMs: null })?.checkedAtMs).toBe(100);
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
      range: { start: null, end: "2026-11-22" },
      workspaces: [],
      refresh: false,
      separateFolders: [],
      locations: {
        claude: path.join(directory, "claude"),
        codex: [path.join(directory, "codex")],
        opencode: { directory: path.join(directory, "opencode"), databaseFile: null },
        antigravity: path.join(directory, "antigravity"),
      },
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

    const parsedJobs: UsageParseJob[] = [];
    const pool: UsageParsePool = {
      run: ({ jobs, commit }) =>
        Effect.forEach(
          jobs,
          (job, index) => {
            parsedJobs.push(job);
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
    const reader = createUsageIndexReader({ store, pool });
    const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };
    const input: UsageIndexReadInput = {
      timeZone: "UTC",
      runtimes: ["claude"],
      enabledRuntimes: ["claude"],
      range: { start: "2026-11-01", end: "2026-11-22" },
      workspaces: [],
      refresh: false,
      separateFolders: [],
      locations: {
        claude: path.join(directory, "claude", "projects"),
        codex: [path.join(directory, "codex", "sessions")],
        opencode: { directory: path.join(directory, "opencode"), databaseFile: null },
        antigravity: path.join(directory, "antigravity"),
      },
    };

    const firstFigures = await Effect.runPromise(
      reader.read({
        input,
        pricing,
        first: true,
        isCancelled: () => false,
        onProgress: () => {},
      }),
    );
    expect(parsedJobs.map((job) => job.runtime)).toEqual(["claude"]);
    expect(firstFigures).not.toBeNull();
    expect(firstFigures?.withoutHistory).toEqual([]);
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

  test("does not dispatch catch-up parse jobs after disabling all runtimes", async () => {
    const claudeProject = path.join(directory, "claude", "projects", "-repo");
    const opencodeDir = path.join(directory, "opencode");
    await mkdir(claudeProject, { recursive: true });
    await mkdir(opencodeDir, { recursive: true });
    await writeFile(path.join(claudeProject, "session.jsonl"), "{}\n");
    await writeFile(path.join(opencodeDir, "opencode.db"), "stub");

    const parsedJobs: UsageParseJob[] = [];
    const pool: UsageParsePool = {
      run: ({ jobs, commit }) =>
        Effect.forEach(
          jobs,
          (job, index) => {
            parsedJobs.push(job);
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
    const reader = createUsageIndexReader({ store, pool });
    const locations = {
      claude: path.join(directory, "claude", "projects"),
      codex: [path.join(directory, "codex", "sessions")],
      opencode: { directory: opencodeDir, databaseFile: null },
      antigravity: path.join(directory, "antigravity"),
    };
    const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };
    // Seed the index with one source so the next read is a later read that triggers catch-up.
    await Effect.runPromise(
      reader.read({
        input: {
          timeZone: "UTC",
          runtimes: ["claude"],
          enabledRuntimes: ["claude"],
          range: { start: "2026-11-01", end: "2026-11-22" },
          workspaces: [],
          refresh: false,
          separateFolders: [],
          locations,
        },
        pricing,
        first: true,
        isCancelled: () => false,
        onProgress: () => {},
      }),
    );
    parsedJobs.length = 0;

    let openCatchUpRates = () => {};
    const catchUpRatesGate = new Promise<void>((resolve) => (openCatchUpRates = resolve));
    let onCatchUpRates = () => {};
    const catchUpWaitingOnRates = new Promise<void>((resolve) => (onCatchUpRates = resolve));
    let rateCalls = 0;
    let onIdle = () => {};
    const idle = new Promise<void>((resolve) => (onIdle = resolve));
    const pending = new Map<number, { resolve: (value: UsageIndexFigures) => void }>();
    const queue = createUsageIndexQueue({
      index: reader,
      rates: {
        current: () =>
          Effect.suspend(() => {
            rateCalls += 1;
            if (rateCalls === 2) {
              onCatchUpRates();
              return Effect.promise(() => catchUpRatesGate).pipe(Effect.as(pricing));
            }
            return Effect.succeed(pricing);
          }),
      },
      reply: (message) => {
        if (message.kind === "result") {
          pending.get(message.requestId)?.resolve(message.result);
          pending.delete(message.requestId);
        } else if (message.kind === "idle") {
          onIdle();
        }
      },
    });

    const config = createDefaultGlobalConfig();
    config.agentRuntimes.claude.enabled = true;
    config.agentRuntimes.claude.executablePath = "/bin/claude";
    config.agentRuntimes.opencode.enabled = true;
    config.agentRuntimes.opencode.executablePath = "/bin/opencode";
    const service = createUsageReportService({
      index: createQueueIndexPort(queue, locations, pending),
      settingsConfig: {
        readGlobalConfig: () => Effect.succeed(config),
        readWorkspaceCatalogSnapshot: () =>
          Effect.succeed({ catalogRevision: 1, workspaceOrder: [], workspaces: [] }),
        defaultWorktreeBasePath: () => path.join(directory, "worktrees"),
        resolveConfiguredPath: (value) => value,
        join: path.join,
      },
      taskOwnership: { listTaskDirectoriesForWorktreeOwnership: () => Effect.succeed([]) },
      timeZone: () => "UTC",
      now: () => Date.parse("2026-11-22T12:00:00Z"),
    });

    // Read claude only; catch-up starts for opencode and pauses before discovery.
    await Effect.runPromise(
      service.read({ range: { kind: "last_30_days" }, runtime: "claude", refresh: true }),
    );
    await catchUpWaitingOnRates;

    // Disable both runtimes, then perform a fresh Usage read (returns empty coverage).
    config.agentRuntimes.claude.enabled = false;
    config.agentRuntimes.opencode.enabled = false;
    const emptyReport = await Effect.runPromise(
      service.read({ range: { kind: "last_30_days" }, runtime: null }),
    );
    expect(emptyReport.coverage).toEqual([]);

    // Release the held catch-up: it must not discover or parse opencode.
    openCatchUpRates();
    await idle;
    expect(parsedJobs).toEqual([]);
  });

  test("retires a first foreground read before discovery when all runtimes are disabled", async () => {
    const claudeProject = path.join(directory, "claude", "projects", "-repo");
    const opencodeDir = path.join(directory, "opencode");
    await mkdir(claudeProject, { recursive: true });
    await mkdir(opencodeDir, { recursive: true });
    await writeFile(path.join(claudeProject, "session.jsonl"), "{}\n");
    await writeFile(path.join(opencodeDir, "opencode.db"), "stub");

    const parsedJobs: UsageParseJob[] = [];
    const pool: UsageParsePool = {
      run: ({ jobs, commit }) =>
        Effect.forEach(
          jobs,
          (job, index) => {
            parsedJobs.push(job);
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
    const reader = createUsageIndexReader({ store, pool });
    const locations = {
      claude: path.join(directory, "claude", "projects"),
      codex: [path.join(directory, "codex", "sessions")],
      opencode: { directory: opencodeDir, databaseFile: null },
      antigravity: path.join(directory, "antigravity"),
    };
    const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };

    let openRates = () => {};
    const ratesGate = new Promise<void>((resolve) => (openRates = resolve));
    let onRates = () => {};
    const ratesStarted = new Promise<void>((resolve) => (onRates = resolve));
    const replies: UsageIndexReply[] = [];
    let onIdle = () => {};
    const idle = new Promise<void>((resolve) => (onIdle = resolve));
    const queue = createUsageIndexQueue({
      index: reader,
      rates: {
        current: () =>
          Effect.suspend(() => {
            onRates();
            return Effect.promise(() => ratesGate).pipe(Effect.as(pricing));
          }),
      },
      reply: (message) => {
        replies.push(message);
        if (message.kind === "idle") onIdle();
      },
    });

    queue.read(1, {
      timeZone: "UTC",
      runtimes: ["claude", "opencode"],
      enabledRuntimes: ["claude", "opencode"],
      range: { start: "2026-11-01", end: "2026-11-22" },
      workspaces: [],
      refresh: false,
      separateFolders: [],
      locations,
    });
    await ratesStarted;
    queue.setEnabledRuntimes([]);
    openRates();
    await idle;

    expect(parsedJobs).toEqual([]);
    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "cancelled", requestId: 1 },
      { kind: "idle" },
    ]);
  });

  test("stops a first read without recording a check when retired mid-parse", async () => {
    const claudeProject = path.join(directory, "claude", "projects", "-repo");
    const opencodeDir = path.join(directory, "opencode");
    await mkdir(claudeProject, { recursive: true });
    await mkdir(opencodeDir, { recursive: true });
    await writeFile(path.join(claudeProject, "session.jsonl"), "{}\n");
    await writeFile(path.join(opencodeDir, "opencode.db"), "stub");

    let retired = false;
    const parsedJobs: UsageParseJob[] = [];
    const pool: UsageParsePool = {
      run: ({ jobs, commit, isCancelled }) =>
        Effect.forEach(
          jobs,
          (job, index) => {
            if (isCancelled()) return Effect.void;
            parsedJobs.push(job);
            retired = true;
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
    const reader = createUsageIndexReader({ store, pool });
    const input: UsageIndexReadInput = {
      timeZone: "UTC",
      runtimes: ["claude", "opencode"],
      enabledRuntimes: ["claude", "opencode"],
      range: { start: "2026-11-01", end: "2026-11-22" },
      workspaces: [],
      refresh: false,
      separateFolders: [],
      locations: {
        claude: path.join(directory, "claude", "projects"),
        codex: [path.join(directory, "codex", "sessions")],
        opencode: { directory: opencodeDir, databaseFile: null },
        antigravity: path.join(directory, "antigravity"),
      },
    };
    const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };

    const result = await Effect.runPromise(
      reader.read({
        input,
        pricing,
        first: true,
        isCancelled: () => false,
        isRetired: () => retired,
        onProgress: () => {},
      }),
    );

    expect(result).toBeNull();
    expect(parsedJobs).toHaveLength(1);
    expect(reader.needsCatchUp(input)).toBe(true);
  });

  test("rejects a delayed service read when runtimes are disabled while awaiting workspace folders", async () => {
    const opencodeDir = path.join(directory, "opencode");
    await mkdir(opencodeDir, { recursive: true });
    await writeFile(path.join(opencodeDir, "opencode.db"), "stub");

    const parsedJobs: UsageParseJob[] = [];
    const pool: UsageParsePool = {
      run: ({ jobs, commit }) =>
        Effect.forEach(
          jobs,
          (job, index) => {
            parsedJobs.push(job);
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
    const reader = createUsageIndexReader({ store, pool });
    const locations = {
      claude: path.join(directory, "claude", "projects"),
      codex: [path.join(directory, "codex", "sessions")],
      opencode: { directory: opencodeDir, databaseFile: null },
      antigravity: path.join(directory, "antigravity"),
    };
    const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };
    const pending = new Map<
      number,
      { resolve: (value: UsageIndexFigures) => void; reject: (error: Error) => void }
    >();
    const queue = createUsageIndexQueue({
      index: reader,
      rates: { current: () => Effect.succeed(pricing) },
      reply: (message) => {
        if (message.kind === "result") {
          pending.get(message.requestId)?.resolve(message.result);
          pending.delete(message.requestId);
        } else if (message.kind === "cancelled") {
          pending.get(message.requestId)?.reject(new Error("cancelled"));
          pending.delete(message.requestId);
        } else if (message.kind === "error") {
          pending.get(message.requestId)?.reject(new Error(message.message));
          pending.delete(message.requestId);
        }
      },
    });

    const config = createDefaultGlobalConfig();
    config.agentRuntimes.opencode.enabled = true;
    config.agentRuntimes.opencode.executablePath = "/bin/opencode";
    let openCatalog = () => {};
    const catalogGate = new Promise<void>((resolve) => (openCatalog = resolve));
    let onCatalog = () => {};
    const catalogStarted = new Promise<void>((resolve) => (onCatalog = resolve));
    const index = createQueueIndexPort(queue, locations, pending);
    const service = createUsageReportService({
      index,
      settingsConfig: {
        readGlobalConfig: () => Effect.succeed(config),
        readWorkspaceCatalogSnapshot: () =>
          Effect.suspend(() => {
            onCatalog();
            return Effect.promise(() => catalogGate).pipe(
              Effect.as({ catalogRevision: 1, workspaceOrder: [], workspaces: [] }),
            );
          }),
        defaultWorktreeBasePath: () => path.join(directory, "worktrees"),
        resolveConfiguredPath: (value) => value,
        join: path.join,
      },
      taskOwnership: { listTaskDirectoriesForWorktreeOwnership: () => Effect.succeed([]) },
      timeZone: () => "UTC",
      now: () => Date.parse("2026-11-22T12:00:00Z"),
    });

    const readPromise = Effect.runPromise(
      Effect.flip(service.read({ range: { kind: "last_30_days" }, runtime: null })),
    );
    await catalogStarted;
    // Deliver an authoritative empty runtime set to the index while the catalog read is pending.
    await Effect.runPromise(index.setEnabledRuntimes([]));
    openCatalog();

    await readPromise;
    expect(parsedJobs).toEqual([]);
  });

  test("re-checks global config after workspace folders and returns empty when runtimes were disabled", async () => {
    const config = createDefaultGlobalConfig();
    config.agentRuntimes.opencode.enabled = true;
    config.agentRuntimes.opencode.executablePath = "/bin/opencode";
    let indexReads = 0;
    let openCatalog = () => {};
    const catalogGate = new Promise<void>((resolve) => (openCatalog = resolve));
    let onCatalog = () => {};
    const catalogStarted = new Promise<void>((resolve) => (onCatalog = resolve));
    const service = createUsageReportService({
      index: {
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
      settingsConfig: {
        readGlobalConfig: () => Effect.succeed(config),
        readWorkspaceCatalogSnapshot: () =>
          Effect.suspend(() => {
            onCatalog();
            return Effect.promise(() => catalogGate).pipe(
              Effect.as({ catalogRevision: 1, workspaceOrder: [], workspaces: [] }),
            );
          }),
        defaultWorktreeBasePath: () => path.join(directory, "worktrees"),
        resolveConfiguredPath: (value) => value,
        join: path.join,
      },
      taskOwnership: { listTaskDirectoriesForWorktreeOwnership: () => Effect.succeed([]) },
      timeZone: () => "UTC",
      now: () => Date.parse("2026-11-22T12:00:00Z"),
    });

    const reportPromise = Effect.runPromise(
      service.read({ range: { kind: "last_30_days" }, runtime: null }),
    );
    await catalogStarted;
    config.agentRuntimes.opencode.enabled = false;
    openCatalog();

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

  test("refreshes with current shared settings after another process disables a runtime", async () => {
    const claudeProject = path.join(directory, "claude", "projects", "-repo");
    const codexRollouts = path.join(directory, "codex", "sessions", "2026", "11", "20");
    await mkdir(claudeProject, { recursive: true });
    await mkdir(codexRollouts, { recursive: true });
    await writeFile(path.join(claudeProject, "session.jsonl"), "{}\n");
    await writeFile(path.join(codexRollouts, "rollout-2026-11-20.jsonl"), "{}\n");

    const parsedRuntimes: string[] = [];
    const pool: UsageParsePool = {
      run: ({ jobs, commit }) =>
        Effect.forEach(
          jobs,
          (job, index) => {
            parsedRuntimes.push(job.runtime);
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
    const reader = createUsageIndexReader({ store, pool });
    const locations = {
      claude: path.join(directory, "claude", "projects"),
      codex: [path.join(directory, "codex", "sessions")],
      opencode: { directory: path.join(directory, "opencode"), databaseFile: null },
      antigravity: path.join(directory, "antigravity"),
    };
    const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };
    const pending = new Map<
      number,
      { resolve: (value: UsageIndexFigures) => void; reject: (error: Error) => void }
    >();
    const queue = createUsageIndexQueue({
      index: reader,
      rates: { current: () => Effect.succeed(pricing) },
      reply: (message) => {
        if (message.kind === "result") {
          pending.get(message.requestId)?.resolve(message.result);
          pending.delete(message.requestId);
        } else if (message.kind === "cancelled") {
          pending.get(message.requestId)?.reject(new Error("cancelled"));
          pending.delete(message.requestId);
        } else if (message.kind === "error") {
          pending.get(message.requestId)?.reject(new Error(message.message));
          pending.delete(message.requestId);
        }
      },
    });

    const config = createDefaultGlobalConfig();
    config.agentRuntimes.claude.enabled = true;
    config.agentRuntimes.claude.executablePath = "/bin/claude";
    config.agentRuntimes.codex.enabled = true;
    config.agentRuntimes.codex.executablePath = "/bin/codex";
    const service = createUsageReportService({
      index: createQueueIndexPort(queue, locations, pending),
      settingsConfig: {
        readGlobalConfig: () => Effect.succeed(config),
        readWorkspaceCatalogSnapshot: () =>
          Effect.succeed({ catalogRevision: 1, workspaceOrder: [], workspaces: [] }),
        defaultWorktreeBasePath: () => path.join(directory, "worktrees"),
        resolveConfiguredPath: (value) => value,
        join: path.join,
      },
      taskOwnership: { listTaskDirectoriesForWorktreeOwnership: () => Effect.succeed([]) },
      timeZone: () => "UTC",
      now: () => Date.parse("2026-11-22T12:00:00Z"),
    });

    const initialReport = await Effect.runPromise(
      service.read({ range: { kind: "last_30_days" }, runtime: null }),
    );
    expect(initialReport.coverage.map((entry) => entry.runtime)).toEqual(["codex", "claude"]);

    // Another process disables Codex in the shared settings without notifying this worker.
    parsedRuntimes.length = 0;
    config.agentRuntimes.codex.enabled = false;
    const refreshed = await Effect.runPromise(
      service.read({ range: { kind: "last_30_days" }, runtime: null, refresh: true }),
    );
    expect(refreshed.coverage.map((entry) => entry.runtime)).toEqual(["claude"]);
    expect(parsedRuntimes).not.toContain("codex");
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
      const pricing = { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };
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
        range: { start: "2026-11-01", end: "2026-11-22" },
        workspaces: [],
        refresh: false,
        separateFolders: [],
        locations: {
          claude: path.join(directory, "claude", "projects"),
          codex: [path.join(directory, "codex", "sessions")],
          opencode: { directory: path.join(directory, "opencode"), databaseFile: null },
          antigravity: path.join(directory, "antigravity"),
        },
      };

      const firstIdle = nextIdle();
      queue.read(1, readInput);
      await firstJobClaimed;
      // Disable then re-enable Claude while the first job is in flight.
      queue.setEnabledRuntimes([]);
      queue.setEnabledRuntimes(["claude"]);
      openFirstJob();
      await firstIdle;

      expect(claimedPaths).toHaveLength(1);
      expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
        { kind: "cancelled", requestId: 1 },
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
