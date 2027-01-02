import { createSessionFoldersTestDouble } from "../../test-support/session-folders";
import { describe, expect, test } from "bun:test";
import type { RuntimeKind, UsageGranularity, UsageRangeInput } from "@openducktor/contracts";
import {
  RUNNER_USAGE_ALL_TIME,
  RUNNER_USAGE_HISTORIES,
  RUNNER_USAGE_WINDOW,
  type RunnerOperationInput,
} from "@openducktor/contracts/runner-link";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { usageReportPeriods } from "../../domain/usage/usage-calendar";
import { EMPTY_USAGE_SUMS, usageFigure } from "../../domain/usage/usage-figure";
import { emptyUsageReport, USAGE_RATES_SOURCE } from "../../domain/usage/usage-report";
import { usageStableId } from "../../domain/usage/usage-stable-id";
import type { RunnerPort } from "../../ports/runner-port";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { UsageSourceLocation } from "../../ports/usage-index-port";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { createTestWorktreeBases } from "../../test-support/worktree-bases";
import { readServerUsage, type ServerUsageDependencies } from "./server-usage";
import { createUsageReportService } from "./usage-report-service";

type UsageRead = RunnerOperationInput<"usage.read">;
type ReadUsage = (input: UsageRead) => Effect.Effect<unknown, Error>;

const NOW_MS = Date.parse("2026-11-21T12:00:00Z");
const TODAY = "2026-11-21";
const USAGE_CAPABILITIES = [RUNNER_USAGE_WINDOW, RUNNER_USAGE_ALL_TIME, RUNNER_USAGE_HISTORIES];

/** The server has one workspace, `repo`. */
const serverOf = (registry: RunnerRegistryPort): ServerUsageDependencies => ({
  registry,
  workspaceIds: () => Effect.succeed(["repo"]),
});

const connectRunners = (
  machines: {
    read: ReadUsage;
    historyKey?: string;
    /** The computer sleeps: its link is open, but it answers nothing. */
    asleep?: boolean;
    capabilities?: string[];
  }[],
) => {
  const ids = machines.map(() => crypto.randomUUID());
  const runners = createTestRunnerRegistry(
    ids.map((runnerId) => ({ runnerId, workspaceId: "repo" })),
  );
  const reads = machines.map((): UsageRead[] => []);
  for (const [
    index,
    { read, historyKey, asleep, capabilities = USAGE_CAPABILITIES },
  ] of machines.entries()) {
    const current = Effect.runSync(runners.registry.resolve({ runnerId: ids[index]! }));
    const invoke = (name: string, input: UsageRead) => {
      if (asleep) return Effect.never;
      if (name === "usage.histories")
        return Effect.succeed(historyKey ? [{ id: "codex", key: historyKey }] : []);
      if (name !== "usage.read") throw new Error(name);
      reads[index]!.push(input);
      return read(input);
    };
    const connection = {
      ...current,
      capabilities,
      // SAFETY: this test runner handles only the two Usage operations above.
      link: {
        ...current.link,
        runner: { ...current.link.runner, invoke: invoke as RunnerPort["invoke"] },
      },
    };
    Effect.runSync(runners.attach(connection, { appVersion: "1", platform: "linux" }));
    Effect.runSync(runners.setStatus(connection, "online"));
  }
  const report = (
    range: UsageRangeInput,
    {
      runtime = null,
      ...input
    }: {
      runtime?: RuntimeKind | null;
      refresh?: boolean;
      targetRunnerId?: string;
      readyRunners?: boolean;
    } = {},
  ) =>
    Effect.runPromise(
      TestClock.setTime(NOW_MS).pipe(
        Effect.andThen(readServerUsage(serverOf(runners.registry), { ...input, range, runtime })),
        Effect.provide(TestClock.layer()),
      ),
    );
  return { ids, reads, registry: runners.registry, report };
};

const sourceOf = (runtimeKind: "claude" | "codex"): UsageSourceLocation =>
  runtimeKind === "claude"
    ? { id: "claude", runtimeKind, runtimeProfileNames: ["Claude"], projectsDirectory: "/claude" }
    : { id: "codex", runtimeKind, runtimeProfileNames: ["Codex"], sessionDirectories: ["/codex"] };

/**
 * The report service of a runner. Its index holds one session of 100 tokens on each date of
 * each enabled runtime.
 */
const runnerWith = (activity: Partial<Record<"claude" | "codex", string[]>>): ReadUsage => {
  const kinds = (["claude", "codex"] as const).filter((kind) => activity[kind]);
  const service = createUsageReportService({
    sessionFolders: createSessionFoldersTestDouble(),
    index: {
      resolveSources: () => Effect.succeed(kinds.map(sourceOf)),
      setEnabledRuntimes: () => Effect.void,
      shutdown: () => Effect.void,
      beginReadScope: () => ({
        syncEnabledRuntimes: () => Effect.void,
        read: (input) => {
          const selected = kinds.filter((kind) => input.runtimes.includes(kind));
          const datesOf = (kind: "claude" | "codex") => (activity[kind] ?? []).toSorted();
          const { range, granularity, periods } = usageReportPeriods(
            input.range,
            Object.fromEntries(selected.map((kind) => [kind, datesOf(kind)[0]])),
            input.runtimes,
          );
          const sums = (runtime: "claude" | "codex", start: string, end: string) => {
            const sessions = datesOf(runtime).filter((date) => date >= start && date <= end).length;
            return { ...EMPTY_USAGE_SUMS, input: sessions * 100, sessions };
          };
          return Effect.succeed({
            resultAtMs: NOW_MS,
            range,
            granularity,
            periodBounds: periods,
            byRuntime: selected.map((runtime) => ({
              runtime,
              ...sums(runtime, range.start, range.end),
            })),
            periods: periods.flatMap(({ start, end }, period) =>
              selected.map((runtime) => ({ period, runtime, ...sums(runtime, start, end) })),
            ),
            byModel: [],
            byProject: [],
            projects: [],
            withoutHistory: [],
            issues: [],
            pricing: { source: USAGE_RATES_SOURCE, updatedAtMs: NOW_MS, failure: null },
          });
        },
      }),
    },
    runtimeProfileService: { listActiveProfiles: () => Effect.succeed([]) },
    settingsConfig: {
      readWorkspaceCatalogSnapshot: () =>
        Effect.succeed({ catalogRevision: 1, workspaceOrder: [], workspaces: [] }),
    },
    worktreeBases: createTestWorktreeBases(),
    taskOwnership: { listTaskDirectoriesForWorktreeOwnership: () => Effect.succeed([]) },
    now: () => NOW_MS,
  });
  return service.read;
};

const SOLO_CASES: { first: string; granularity: UsageGranularity; periods: number }[] = [
  { first: "2026-11-02", granularity: "day", periods: 20 },
  { first: "2026-06-01", granularity: "week", periods: 25 },
  { first: "2025-01-15", granularity: "month", periods: 23 },
];

describe("All time", () => {
  test.each(SOLO_CASES)("reads one runner once, by $granularity from $first", async (expected) => {
    const { reads, report } = connectRunners([
      { read: runnerWith({ claude: [expected.first, TODAY], codex: ["2026-11-10"] }) },
    ]);
    const result = await report({ kind: "all_time" });
    expect(reads[0]).toHaveLength(1);
    expect(result).toMatchObject({ incomplete: false, missing: [] });
    expect(result.report?.range).toEqual({ start: expected.first, end: TODAY });
    expect(result.report?.granularity).toBe(expected.granularity);
    expect(result.report?.periods).toHaveLength(expected.periods);
    expect(result.report?.periods[0]?.runtimes[0]?.figure.sessions).toBe(1);
    expect(result.report?.totals.tokens.processed).toBe(300);
  });

  test("starts at the earliest activity of the selected runtime", async () => {
    const { report } = connectRunners([
      { read: runnerWith({ claude: ["2025-01-15"], codex: ["2026-11-10"] }) },
    ]);
    const result = await report({ kind: "all_time" }, { runtime: "codex" });
    expect(result.report?.range).toEqual({ start: "2026-11-10", end: TODAY });
    expect(result.report?.granularity).toBe("day");
  });

  test("shares the earliest start of all runners and reads only the later ones again", async () => {
    const { ids, reads, report } = connectRunners([
      { read: runnerWith({ codex: ["2026-11-10"] }) },
      { read: runnerWith({ claude: ["2026-06-03", TODAY] }) },
      { read: runnerWith({ codex: [] }) },
    ]);
    const result = await report({ kind: "all_time" }, { refresh: true });
    expect(result).toMatchObject({ contributors: ids, incomplete: false, missing: [] });
    expect(result.report?.range).toEqual({ start: "2026-06-03", end: TODAY });
    expect(result.report?.granularity).toBe("week");
    expect(result.report?.totals.sessions).toBe(3);
    expect(
      result.report?.periods.flatMap((period) =>
        period.runtimes.filter((row) => row.figure.sessions > 0).map(() => period.start),
      ),
    ).toEqual(["2026-06-03", "2026-11-09", "2026-11-16"]);
    // The second read uses the source check of the first one, so it asks for no refresh.
    const later = [
      { start: null, refresh: true },
      { start: "2026-06-03", refresh: undefined },
    ];
    expect(
      reads.map((rows) => rows.map(({ range, refresh }) => ({ start: range.start, refresh }))),
    ).toEqual([later, [{ start: null, refresh: true }], later]);
  });

  test("names a runner that cannot start at its earliest activity", async () => {
    const { ids, reads, report } = connectRunners([
      { read: runnerWith({ claude: ["2026-11-10"] }) },
      { read: runnerWith({ codex: ["2026-01-10"] }), capabilities: [RUNNER_USAGE_WINDOW] },
    ]);
    const result = await report({ kind: "all_time" });
    expect(result).toMatchObject({ contributors: [ids[0]], incomplete: true });
    expect(result.missing).toMatchObject([
      { runnerId: ids[1], message: expect.stringContaining("Update OpenDucktor on this runner") },
    ]);
    expect(result.report?.range.start).toBe("2026-11-10");
    expect(reads[1]).toEqual([]);

    const recent = await report({ kind: "last_30_days" });
    expect(recent).toMatchObject({ contributors: ids, missing: [] });
  });
});

describe("a runtime filter", () => {
  test("a runner without the runtime leaves the report complete", async () => {
    const { ids, report } = connectRunners([
      { read: runnerWith({ claude: [TODAY], codex: [TODAY] }) },
      { read: runnerWith({ claude: [TODAY] }) },
    ]);
    const result = await report({ kind: "last_7_days" }, { runtime: "codex" });
    expect(result).toMatchObject({ contributors: ids, incomplete: false, missing: [] });
    expect(result.report?.totals).toMatchObject({ sessions: 1, complete: true });
    expect(result.report?.coverage).toEqual([{ runtime: "codex", state: "complete", issues: [] }]);
    expect(result.report?.pricing.updatedAt).toBe(new Date(NOW_MS).toISOString());
  });

  test("fails when no runner has the runtime", async () => {
    const { report } = connectRunners([{ read: runnerWith({ claude: [TODAY] }) }]);
    await expect(report({ kind: "last_7_days" }, { runtime: "codex" })).rejects.toThrow(
      "Codex is disabled or not configured.",
    );
  });
});

test("a runner that answers with another window does not contribute", async () => {
  const { report } = connectRunners([
    {
      read: ({ timeZone, range }) =>
        Effect.succeed(
          emptyUsageReport({
            timeZone,
            readRange: { ...range, start: "2026-11-20" },
            nowMs: NOW_MS,
          }),
        ),
    },
  ]);
  expect(await report({ kind: "last_7_days" })).toMatchObject({
    report: null,
    missing: [{ message: expect.stringContaining("different usage period") }],
  });
});

test("two runners share one history but keep separate histories with equal paths on other machines", async () => {
  const read: ReadUsage = ({ timeZone, range, excludeSourceIds }) => {
    const report = emptyUsageReport({ timeZone, readRange: range, nowMs: NOW_MS });
    if (!excludeSourceIds?.includes("codex"))
      report.totals = usageFigure(
        { ...EMPTY_USAGE_SUMS, input: 100, sessions: 1, costUsd: 1 },
        true,
      );
    return Effect.succeed(report);
  };
  const { ids, reads, registry, report } = connectRunners([
    { read, historyKey: "same-machine" },
    { read, historyKey: "same-machine" },
    { read, historyKey: "other-machine" },
  ]);
  const result = await report({ kind: "last_30_days" });
  expect(result.missing).toEqual([]);
  expect(result.report?.totals).toMatchObject({
    sessions: 2,
    tokens: { processed: 200 },
    cost: { usd: 2 },
  });
  expect(reads.map((rows) => rows.length)).toEqual([1, 1, 1]);
  const single = await Effect.runPromise(
    readServerUsage(serverOf(registry), {
      runtime: null,
      range: { kind: "last_30_days" },
      usageSourceId: ids[1] + ":codex",
    }),
  );
  expect(single.report?.totals.sessions).toBe(1);
});

describe("the runners of a report", () => {
  const usageOf = (input: number) => usageFigure({ ...EMPTY_USAGE_SUMS, input, sessions: 1 }, true);
  /** A runner with usage in the workspace `repo` and in a folder that is equal on each machine. */
  const readOf =
    (workspaceTokens: number, folderTokens: number): ReadUsage =>
    ({ timeZone, range }) => {
      const report = emptyUsageReport({ timeZone, readRange: range, nowMs: NOW_MS });
      report.totals = usageOf(workspaceTokens + folderTokens);
      report.byProject = [
        { id: usageStableId("workspace:repo"), label: "Repo", figure: usageOf(workspaceTokens) },
        { id: usageStableId("path:/scratch"), label: "scratch", figure: usageOf(folderTokens) },
      ];
      return Effect.succeed(report);
    };

  test("a workspace counts once across runners, and equal folders stay apart", async () => {
    const { ids, report } = connectRunners([{ read: readOf(100, 10) }, { read: readOf(50, 20) }]);
    const result = await report({ kind: "last_7_days" });
    expect(result.byRunner?.map((row) => [row.runnerId, row.figure.tokens.processed])).toEqual([
      [ids[0]!, 110],
      [ids[1]!, 70],
    ]);
    const projects = result.report?.byProject ?? [];
    expect(projects.map((row) => row.figure.tokens.processed)).toEqual([150, 20, 10]);
    expect(projects[0]).toMatchObject({ label: "Repo", figure: { sessions: 2 } });
    expect(projects.slice(1).map((row) => [row.id.split(":")[0], row.label])).toEqual([
      [ids[1]!, "scratch"],
      [ids[0]!, "scratch"],
    ]);
  });

  test("a runner filter reads that runner only", async () => {
    const { ids, reads, report } = connectRunners([
      { read: readOf(100, 10) },
      { read: readOf(50, 20) },
    ]);
    const result = await report({ kind: "last_7_days" }, { targetRunnerId: ids[1]! });
    expect(reads.map((rows) => rows.length)).toEqual([0, 1]);
    expect(reads[1]?.[0]).not.toHaveProperty("targetRunnerId");
    expect(result).toMatchObject({ contributors: [ids[1]], incomplete: false, missing: [] });
    expect(result.report?.byProject.map((row) => row.label)).toEqual(["Repo", "scratch"]);
    await expect(
      report({ kind: "last_7_days" }, { targetRunnerId: crypto.randomUUID() }),
    ).rejects.toThrow("This runner is not registered.");
  });
});

describe("a read of the ready runners", () => {
  const never: ReadUsage = () => Effect.never;
  /** Reads, and moves the clock past the wait for slow runners. */
  const readReady = (runners: ReturnType<typeof connectRunners>) =>
    Effect.runPromise(
      readServerUsage(serverOf(runners.registry), {
        runtime: null,
        range: { kind: "custom", start: "2026-11-15", end: TODAY },
        readyRunners: true,
      }).pipe(
        Effect.forkChild,
        Effect.flatMap((fiber) =>
          TestClock.adjust("2 seconds").pipe(Effect.andThen(Fiber.join(fiber))),
        ),
        Effect.provide(TestClock.layer()),
      ),
    );

  test("answers without a slow runner, and names it", async () => {
    const runners = connectRunners([{ read: runnerWith({ claude: [TODAY] }) }, { read: never }]);
    const result = await readReady(runners);
    expect(result).toMatchObject({
      contributors: [runners.ids[0]],
      incomplete: true,
      missing: [],
      pending: [{ runnerId: runners.ids[1] }],
    });
    expect(result.report?.totals).toMatchObject({ sessions: 1, complete: true });
    expect(runners.reads[1]?.[0]).not.toHaveProperty("readyRunners");
  });

  test("waits for a runner with activity, not for one without", async () => {
    const late: ReadUsage = (input) =>
      runnerWith({ claude: [TODAY] })(input).pipe(Effect.delay("1500 millis"));
    const runners = connectRunners([
      { read: runnerWith({ claude: [] }) },
      { read: late },
      { read: never },
    ]);
    const result = await readReady(runners);
    expect(result.contributors).toEqual(runners.ids.slice(0, 2));
    expect(result.pending?.map((row) => row.runnerId)).toEqual([runners.ids[2]!]);
  });

  test("does not wait for the histories of a computer that sleeps", async () => {
    const runners = connectRunners([
      { read: never, asleep: true },
      { read: runnerWith({ claude: [TODAY] }) },
    ]);
    const result = await readReady(runners);
    expect(result).toMatchObject({
      contributors: [runners.ids[1]],
      missing: [],
      pending: [{ runnerId: runners.ids[0] }],
    });
    expect(result.report?.totals.sessions).toBe(1);
  });

  test("names the pending runner also when no ready one has a report", async () => {
    const failing: ReadUsage = () => Effect.fail(new Error("Cannot read."));
    const runners = connectRunners([{ read: never, asleep: true }, { read: failing }]);
    expect(await readReady(runners)).toMatchObject({
      report: null,
      missing: [{ runnerId: runners.ids[1] }],
      pending: [{ runnerId: runners.ids[0] }],
    });
  });

  test("has no pending runner when all answer in time", async () => {
    const read = runnerWith({ claude: [TODAY] });
    const result = await readReady(connectRunners([{ read }, { read }]));
    expect(result).not.toHaveProperty("pending");
    expect(result.report?.totals.sessions).toBe(2);
  });
});
