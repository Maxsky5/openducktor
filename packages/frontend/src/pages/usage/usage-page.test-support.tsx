import {
  TEST_RUNNER_ID,
  seedTestRunner,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { jest, mock } from "bun:test";
import {
  type AgentRuntimes,
  type AggregateUsageReport,
  DEFAULT_AGENT_RUNTIMES,
  knownRuntimeKindValues,
  type RuntimeKind,
  type UsageFigure,
  type UsageReport,
  type UsageReportReadInput,
  usageReportSchema,
} from "@openducktor/contracts";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { AppRuntimeProvider } from "@openducktor/frontend-core/app-state/providers/app-runtime-provider";
import type {
  RunnerChangeListener,
  UsageProgressListener,
} from "@openducktor/frontend-core/connection/host-connection";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, render } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryProvider } from "@/test-utils/query-provider";
import type { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { UsagePage } from "./usage-page";
import { MINIMUM_LOADER_MS } from "@openducktor/frontend-core/lib/use-minimum-loader";

export const configuredRuntimes = (
  overrides: Partial<Record<RuntimeKind, { enabled: boolean; executablePath: string }>> = {},
): AgentRuntimes => {
  const base = structuredClone(DEFAULT_AGENT_RUNTIMES);
  for (const kind of knownRuntimeKindValues) {
    const setting = overrides[kind] ?? { enabled: true, executablePath: `/bin/${kind}` };
    base[kind].enabled = setting.enabled;
    base[kind].executablePath = setting.executablePath;
  }
  return base;
};

export const enabledOnlyRuntimes = (...enabled: readonly RuntimeKind[]): AgentRuntimes => {
  const allowed = new Set<RuntimeKind>(enabled);
  const overrides: Partial<Record<RuntimeKind, { enabled: boolean; executablePath: string }>> = {};
  for (const kind of knownRuntimeKindValues) {
    overrides[kind] = allowed.has(kind)
      ? { enabled: true, executablePath: `/bin/${kind}` }
      : { enabled: false, executablePath: "" };
  }
  return configuredRuntimes(overrides);
};

export const figure = (overrides: Partial<UsageFigure> = {}): UsageFigure => ({
  tokens: {
    input: 1_000,
    cacheRead: 2_000_000,
    cacheWrite: 500,
    output: 3_500,
    processed: 2_005_000,
  },
  unmeasured: 0,
  sessions: 4,
  complete: true,
  cost: { usd: 12.5, state: "partial", unpricedTokens: 501_250 },
  ...overrides,
});

export const report = (overrides: Partial<UsageReport> = {}): UsageReport =>
  usageReportSchema.parse({
    timeZone: "Europe/Paris",
    range: { start: "2026-11-20", end: "2026-11-21" },
    granularity: "day",
    resultAt: "2026-11-21T10:00:00.000Z",
    pricing: { source: "models.dev", updatedAt: "2026-11-21T08:00:00.000Z", issue: null },
    totals: figure(),
    periods: [
      {
        start: "2026-11-20",
        end: "2026-11-20",
        runtimes: [{ runtime: "claude", figure: figure() }],
      },
      {
        start: "2026-11-21",
        end: "2026-11-21",
        runtimes: [{ runtime: "claude", figure: figure() }],
      },
    ],
    byRuntime: [{ runtime: "claude", figure: figure() }],
    byModel: [{ id: "m1", provider: "anthropic", model: "claude-opus-5-5", figure: figure() }],
    byProject: [{ id: "p1", label: "openducktor", figure: figure() }],
    coverage: [{ runtime: "claude", state: "complete", issues: [] }],
    ...overrides,
  });

/** A report whose only runtime has the given number of sessions. */
export const runtimeReport = (runtime: RuntimeKind, sessions: number): UsageReport =>
  report({
    totals: figure({ sessions }),
    byRuntime: [{ runtime, figure: figure({ sessions }) }],
    coverage: [{ runtime, state: "complete", issues: [] }],
  });

export const emptyFigure = (): UsageFigure =>
  figure({
    tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, processed: 0 },
    sessions: 0,
    cost: { usd: 0, state: "none", unpricedTokens: 0 },
  });

/** Holds the progress listener of the page, so a test can send progress events. */
export type ProgressChannel = { listener: UsageProgressListener | null };

/** Holds the runner listener of the connection, so a test can send registry events. */
type RunnerEventChannel = { listener: RunnerChangeListener | null };

const withCoverage =
  (
    read: (input: UsageReportReadInput) => Promise<UsageReport>,
    missing: AggregateUsageReport["missing"] = [],
    byRunner: NonNullable<AggregateUsageReport["byRunner"]> = [],
  ) =>
  async (input: UsageReportReadInput) => ({
    report: await read(input),
    incomplete: missing.length > 0,
    contributors: [TEST_RUNNER_ID],
    missing: [...missing],
    byRunner,
  });

export const renderPage = (
  usageReportRead: (input: UsageReportReadInput) => Promise<UsageReport>,
  progress: ProgressChannel = { listener: null },
  agentRuntimes: AgentRuntimes = configuredRuntimes(),
  missing: AggregateUsageReport["missing"] = [],
  /** The other online runners, with their totals. */
  others: readonly { runnerId: string; displayName: string; figure: UsageFigure }[] = [],
  /** What the host answers to a read of the ready runners. By default, all runners are ready. */
  ready?: () => AggregateUsageReport,
) => {
  const read = mock(usageReportRead);
  const runnerEvents: RunnerEventChannel = { listener: null };
  const list = testRunnersList();
  for (const { runnerId, displayName, status } of missing)
    list.runners.push({ ...list.runners[0]!, kind: "remote", runnerId, displayName, status });
  for (const { runnerId, displayName } of others)
    list.runners.push({ ...list.runners[0]!, kind: "remote", runnerId, displayName });
  const readAll = withCoverage(read, missing, [
    { runnerId: TEST_RUNNER_ID, figure: figure() },
    ...others.map(({ runnerId, figure: total }) => ({ runnerId, figure: total })),
  ]);
  const host = createTestHostConnection({
    subscribeRunnerChanges: async (listener) => {
      runnerEvents.listener = listener;
      return () => {
        runnerEvents.listener = null;
      };
    },
    client: {
      runnersList: async () => list,
      usageReportRead: async (input) => {
        if (input.readyRunners && ready) return ready();
        return readAll(input);
      },
      usageSourcesList: async () => [
        { id: "claude", runtimeKind: "claude", runtimeProfileNames: ["Claude"] },
      ],
    },
    subscribeUsageProgress: async (listener) => {
      progress.listener = listener;
      return () => {
        progress.listener = null;
      };
    },
  });
  const connection = createTestClientConnection({ host });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const renderTree = (runtimes: AgentRuntimes) => (
    <QueryProvider connection={connection}>
      <RuntimeDefinitionsContext.Provider
        value={createRuntimeDefinitionsContextValue({ agentRuntimes: runtimes })}
      >
        <TooltipProvider>
          <UsagePage />
        </TooltipProvider>
      </RuntimeDefinitionsContext.Provider>
    </QueryProvider>
  );
  const rendered = render(renderTree(agentRuntimes));
  return {
    read,
    connection,
    runnerEvents,
    queryClient: connection.queryClient,
    rerenderWithRuntimes: (nextRuntimes: AgentRuntimes) =>
      rendered.rerender(renderTree(nextRuntimes)),
  };
};

export const renderPageWithAppRuntime = ({
  workspaceGetSettingsSnapshot,
  usageReportRead,
  progress,
}: {
  workspaceGetSettingsSnapshot: () => Promise<ReturnType<typeof createSettingsSnapshotFixture>>;
  usageReportRead: (input: UsageReportReadInput) => Promise<UsageReport>;
  progress?: ProgressChannel;
}) => {
  const host = createTestHostConnection({
    client: {
      runtimeDefinitionsList: mock(async () => []),
      workspaceGetSettingsSnapshot,
      usageReportRead: withCoverage(usageReportRead),
    },
    subscribeUsageProgress: async (listener) => {
      if (progress) progress.listener = listener;
      return () => {
        if (progress) progress.listener = null;
      };
    },
  });
  const connection = createTestClientConnection({ host });
  seedTestRunner(connection.queryClient);
  render(
    <QueryProvider connection={connection}>
      <AppRuntimeProvider
        loadRepoRuntimeCatalog={async () => {
          throw new Error("Runtime catalog loader not used in usage test.");
        }}
        loadRepoRuntimeFileSearch={async () => []}
      >
        <TooltipProvider>
          <UsagePage />
        </TooltipProvider>
      </AppRuntimeProvider>
    </QueryProvider>,
  );
  return { connection };
};

export const advanceClock = (ms: number) => act(() => jest.advanceTimersByTime(ms));

export const flushQueryResult = async () => {
  await act(async () => {});
  // TanStack Query notifies its React subscribers on the next timer tick.
  advanceClock(1);
  // A read that starts on that tick reads the cached runner first, then calls the host.
  await act(async () => {});
};

export const renderAfterInitialRead = async (
  usageReportRead: (input: UsageReportReadInput) => Promise<UsageReport>,
  agentRuntimes: AgentRuntimes = configuredRuntimes(),
) => {
  jest.useFakeTimers();
  try {
    const result = renderPage(usageReportRead, { listener: null }, agentRuntimes);
    await flushQueryResult();
    advanceClock(MINIMUM_LOADER_MS);
    return result.read;
  } finally {
    jest.useRealTimers();
  }
};
