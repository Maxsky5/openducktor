import { describe, expect, jest, mock, test } from "bun:test";
import {
  type AgentRuntimes,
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
import type { UsageProgressListener } from "@openducktor/frontend-core/connection/host-connection";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryProvider } from "@/test-utils/query-provider";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { UsagePage } from "./usage-page";
import { SKELETON_MIN_MS } from "./use-skeleton-hold";

const configuredRuntimes = (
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

const figure = (overrides: Partial<UsageFigure> = {}): UsageFigure => ({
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

const report = (overrides: Partial<UsageReport> = {}): UsageReport =>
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

const emptyFigure = (): UsageFigure =>
  figure({
    tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, processed: 0 },
    sessions: 0,
    cost: { usd: 0, state: "none", unpricedTokens: 0 },
  });

/** Holds the progress listener of the page, so a test can send progress events. */
type ProgressChannel = { listener: UsageProgressListener | null };

const renderPage = (
  usageReportRead: (input: UsageReportReadInput) => Promise<UsageReport>,
  progress: ProgressChannel = { listener: null },
  agentRuntimes: AgentRuntimes = configuredRuntimes(),
) => {
  const read = mock(usageReportRead);
  const host = createTestHostConnection({
    client: { usageReportRead: read },
    subscribeUsageProgress: async (listener) => {
      progress.listener = listener;
      return () => {
        progress.listener = null;
      };
    },
  });
  const connection = createTestClientConnection({ host });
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
    rerenderWithRuntimes: (nextRuntimes: AgentRuntimes) =>
      rendered.rerender(renderTree(nextRuntimes)),
  };
};

const advanceClock = (ms: number) => act(() => jest.advanceTimersByTime(ms));

const flushQueryResult = async () => {
  await act(async () => {});
  // TanStack Query notifies its React subscribers on the next timer tick.
  advanceClock(1);
};

const renderAfterInitialRead = async (
  usageReportRead: (input: UsageReportReadInput) => Promise<UsageReport>,
  agentRuntimes: AgentRuntimes = configuredRuntimes(),
) => {
  jest.useFakeTimers();
  try {
    const result = renderPage(usageReportRead, { listener: null }, agentRuntimes);
    await flushQueryResult();
    advanceClock(SKELETON_MIN_MS);
    return result.read;
  } finally {
    jest.useRealTimers();
  }
};

const NO_COUNTS = "These requests have no token counts.";
const UNCONFIRMED = "Some history could not be read, so a zero is not confirmed.";

const chooseMetric = (name: "Tokens" | "Cost") =>
  fireEvent.click(screen.getByRole("radio", { name }));

describe("UsagePage", () => {
  test("shows the headline tokens and switches to the estimated cost", async () => {
    const read = await renderAfterInitialRead(async () => report());
    expect(screen.getByText("Processed tokens")).toBeTruthy();
    expect(screen.getAllByText("2.01M").length).toBeGreaterThan(0);
    expect(screen.getByText("4 sessions · $12.50")).toBeTruthy();
    expect(read.mock.calls[0]?.[0]).toEqual({
      range: { kind: "last_30_days" },
      runtime: null,
    });

    chooseMetric("Cost");
    expect(screen.getByText("Estimated API cost")).toBeTruthy();
    expect(screen.getByText("4 sessions · 2.01M tokens")).toBeTruthy();
    expect(screen.getByText("25.0% of tokens unpriced")).toBeTruthy();
  });

  test("shows the cache hit rate, the busiest day, and averages", async () => {
    await renderAfterInitialRead(async () => report());
    const highlights = within(screen.getByRole("region", { name: "Highlights" }));
    // 2,000,000 cache reads of 2,001,500 input-side tokens.
    expect(highlights.getByText("99.9%")).toBeTruthy();
    expect(highlights.getByText("Busiest day")).toBeTruthy();
    expect(highlights.getByText("Daily average")).toBeTruthy();
    expect(highlights.getByText("Per session")).toBeTruthy();
  });

  test("shows the progress of a first read of the history", async () => {
    const progress: ProgressChannel = { listener: null };
    jest.useFakeTimers();
    try {
      renderPage(() => new Promise<UsageReport>(() => {}), progress);
      const runtime = (
        runtime: "claude" | "opencode",
        progress: number,
        done: number,
        total: number | null,
      ) => ({ runtime, progress, done: progress === 1, sessions: { done, total } });
      // A first read shows at once, already while it finds the history.
      await act(() =>
        progress.listener?.({
          phase: "preparing",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T09:59:59.000Z",
          runtimes: [],
        }),
      );
      // The skeleton stays half a second, then the card fades in.
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByText("Finding your agent history")).toBeTruthy();
      expect(screen.getAllByText("Finding sessions…")).toHaveLength(4);
      await act(() =>
        progress.listener?.({
          phase: "reading",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T10:00:00.000Z",
          runtimes: [runtime("claude", 0.5, 2, 4), runtime("opencode", 0.25, 1, null)],
        }),
      );
      expect(screen.getByText("Reading your agent history")).toBeTruthy();
      expect(screen.getByText("2 of 4 sessions")).toBeTruthy();
      expect(screen.getByText("1 session read, counting the rest…")).toBeTruthy();
      // Codex and Antigravity have no history on this host.
      expect(screen.getAllByText("No history")).toHaveLength(2);
      // The parse is 80% of the ring: (50% + 25%) / 2 of it, before OpenCode knows its sessions.
      expect(
        screen
          .getByRole("progressbar", { name: "Usage history read" })
          .getAttribute("aria-valuenow"),
      ).toBe("30");
      await act(() =>
        progress.listener?.({
          phase: "summarizing",
          summarized: 0.5,
          first: true,
          startedAt: "2026-11-21T10:00:00.000Z",
          runtimes: [runtime("claude", 1, 4, 4), runtime("opencode", 1, 3, 3)],
        }),
      );
      expect(screen.getByText("Building the daily totals")).toBeTruthy();
      expect(screen.getByText("of 7")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test("shows a later read only once it has parsed for a moment", async () => {
    const progress: ProgressChannel = { listener: null };
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
      renderPage(() => new Promise<UsageReport>(() => {}), progress);
      await act(() =>
        progress.listener?.({
          phase: "reading",
          summarized: 0,
          first: false,
          startedAt: "2026-11-21T10:00:00.000Z",
          runtimes: [
            { runtime: "codex", progress: 0.5, done: false, sessions: { done: 1, total: 2 } },
          ],
        }),
      );
      // A short read never shows the card.
      advanceClock(1_499);
      expect(screen.queryByText("Reading your agent history")).toBeNull();
      advanceClock(1);
      // The skeleton has held for 500 ms already and releases on the next tick.
      advanceClock(1);
      expect(screen.getByText("Reading your agent history")).toBeTruthy();
      expect(screen.getAllByText("Up to date")).toHaveLength(3);
    } finally {
      jest.useRealTimers();
    }
  });

  test("keeps the skeleton half a second, then reveals the result", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
      const startedAt = Date.now();
      renderPage(async () => report());
      await flushQueryResult();
      advanceClock(startedAt + 499 - Date.now());
      expect(screen.getByText("Loading usage")).toBeTruthy();
      expect(screen.queryByText("Processed tokens")).toBeNull();
      advanceClock(1);
      expect(screen.getByText("Processed tokens")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test("checks the history again on Refresh only", async () => {
    const read = await renderAfterInitialRead(async () => report());
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.calls.map((call) => call[0].refresh)).toEqual([undefined, true]);
  });

  test("names a rate download problem under Sources", async () => {
    await renderAfterInitialRead(async () =>
      report({
        pricing: {
          source: "models.dev",
          updatedAt: null,
          issue: "Usage could not load the API rates from models.dev: offline.",
        },
      }),
    );
    expect(
      screen.getByText("Usage could not load the API rates from models.dev: offline."),
    ).toBeTruthy();
    expect(screen.getByText(/Without API rates, costs show a dash/)).toBeTruthy();
  });

  test("keeps the shown result, marked as loading, until the next selection arrives", async () => {
    let finish: (value: UsageReport) => void = () => {};
    const read = await renderAfterInitialRead((input) =>
      input.range.kind === "last_30_days"
        ? Promise.resolve(report())
        : new Promise<UsageReport>((resolve) => {
            finish = resolve;
          }),
    );
    fireEvent.click(screen.getByRole("radio", { name: "90 days" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.calls[1]?.[0]).toEqual({
      range: { kind: "last_90_days" },
      runtime: null,
    });
    expect(screen.getByText("Loading the selected usage…")).toBeTruthy();
    expect(screen.getByText("Processed tokens")).toBeTruthy();
    expect(screen.queryByText(/first read of a large history/)).toBeNull();
    finish(report({ range: { start: "2026-08-24", end: "2026-11-21" } }));
    expect(await screen.findByText(/Aug 24 – Nov 21, 2026/)).toBeTruthy();
    expect(screen.queryByText("Loading the selected usage…")).toBeNull();
  });

  test("shows the failure of a new selection instead of the previous result", async () => {
    await renderAfterInitialRead(async (input) => {
      if (input.range.kind === "last_30_days") return report();
      throw new Error("The usage index is locked.");
    });
    fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
    expect(await screen.findByText("The usage index is locked.")).toBeTruthy();
    expect(screen.queryByText("Processed tokens")).toBeNull();
  });

  test("tells the user to update a host without Usage", async () => {
    await renderAfterInitialRead(async () => {
      throw new RemoteConnectionError({
        code: "function_unavailable",
        message: "Shell function usage_report_read is unavailable remotely.",
        nextAction: "Use the local shell for this action.",
      });
    });
    expect(screen.getByText("This host does not have Usage")).toBeTruthy();
    expect(screen.getByText("Update OpenDucktor on the host, then open Usage again.")).toBeTruthy();
  });

  test("shows a read failure with Retry, which reads again", async () => {
    let calls = 0;
    const read = await renderAfterInitialRead(async () => {
      calls++;
      if (calls === 1) throw new Error("The usage index is locked.");
      return report();
    });
    expect(screen.getByText("The usage index is locked.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Processed tokens")).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("checks a custom range before it reads it", async () => {
    const read = await renderAfterInitialRead(async ({ range }) =>
      range.kind === "custom"
        ? report({ range: { start: range.start, end: range.end } })
        : report(),
    );
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));

    const start = screen.getByLabelText("From");
    const end = screen.getByLabelText("To");
    fireEvent.change(start, { target: { value: "2026-11-10" } });
    fireEvent.change(end, { target: { value: "2026-11-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "The end date must be on or after the start date.",
    );
    expect(read).toHaveBeenCalledTimes(1);

    fireEvent.change(end, { target: { value: "9999-12-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Use dates from Jan 1, 2000 to Dec 31, 2099.",
    );
    expect(read).toHaveBeenCalledTimes(1);

    fireEvent.change(end, { target: { value: "2026-11-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText("Nov 10 – Nov 15, 2026")).toBeTruthy();
    expect(read.mock.calls[1]?.[0]).toEqual({
      range: { kind: "custom", start: "2026-11-10", end: "2026-11-15" },
      runtime: null,
    });
  });

  test("says when the host has no runtime history", async () => {
    await renderAfterInitialRead(async () =>
      report({
        totals: emptyFigure(),
        periods: [],
        byRuntime: [],
        byModel: [],
        byProject: [],
        coverage: [
          { runtime: "claude", state: "no_history", issues: [] },
          { runtime: "codex", state: "no_history", issues: [] },
        ],
      }),
    );
    expect(screen.getByText("No runtime history on this host")).toBeTruthy();
  });

  test("says when unreadable history can hide activity", async () => {
    await renderAfterInitialRead(async () =>
      report({
        totals: { ...emptyFigure(), complete: false },
        periods: [],
        byRuntime: [],
        byModel: [],
        byProject: [],
        coverage: [
          {
            runtime: "claude",
            state: "partial",
            issues: [{ code: "unreadable", message: "Cannot read.", nextAction: null }],
          },
        ],
      }),
    );
    expect(screen.getByText("No readable activity in this range")).toBeTruthy();
    expect(screen.getByText("Cannot read.")).toBeTruthy();
  });

  test("shows requests without token counts as missing counts, not zeros", async () => {
    const unmeasured = () =>
      figure({
        tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, processed: 0 },
        unmeasured: 1,
        sessions: 1,
        cost: { usd: 0, state: "unavailable", unpricedTokens: 0 },
      });
    await renderAfterInitialRead(async () =>
      report({
        totals: unmeasured(),
        periods: [
          {
            start: "2026-11-20",
            end: "2026-11-21",
            runtimes: [{ runtime: "claude", figure: unmeasured() }],
          },
        ],
        byRuntime: [{ runtime: "claude", figure: unmeasured() }],
        byModel: [],
        byProject: [],
      }),
    );
    // The total and the runtime row give the reason; tokens by type names it too.
    expect(screen.getAllByLabelText(NO_COUNTS).length).toBeGreaterThan(1);
    expect(screen.getByText(NO_COUNTS)).toBeTruthy();
    chooseMetric("Cost");
    expect(screen.getAllByLabelText(NO_COUNTS).length).toBeGreaterThan(1);
  });

  test("keeps a date draft while the runtime changes, and keeps focus on Apply", async () => {
    const read = await renderAfterInitialRead(async ({ range, runtime }) => {
      if (range.kind === "custom") return report({ range: { start: range.start, end: range.end } });
      return runtime === "codex" ? report({ totals: figure({ sessions: 2 }) }) : report();
    });
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    const start = screen.getByLabelText("From");
    fireEvent.change(start, { target: { value: "2026-11-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
    fireEvent.click(await screen.findByRole("option", { name: /Codex/ }));
    expect(await screen.findByText("2 sessions · $12.50")).toBeTruthy();
    expect(read.mock.calls.at(-1)?.[0].runtime).toBe("codex");
    expect(screen.getByLabelText<HTMLInputElement>("From").value).toBe("2026-11-02");
    const apply = screen.getByRole("button", { name: "Apply" });
    apply.focus();
    fireEvent.click(apply);
    expect(await screen.findByText("Nov 2 – Nov 21, 2026")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Apply" }));
  });

  test("names the selected runtime when it has no history", async () => {
    await renderAfterInitialRead(async () =>
      report({
        totals: emptyFigure(),
        periods: [],
        byRuntime: [],
        byModel: [],
        byProject: [],
        coverage: [{ runtime: "codex", state: "no_history", issues: [] }],
      }),
    );
    expect(screen.getByText("No Codex history on this host")).toBeTruthy();
  });

  test("marks incomplete values and never shows an unconfirmed zero as zero", async () => {
    const zero = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, processed: 0 };
    await renderAfterInitialRead(async () =>
      report({
        totals: figure({ complete: false }),
        byRuntime: [
          { runtime: "claude", figure: figure({ complete: false }) },
          {
            runtime: "codex",
            figure: figure({
              tokens: zero,
              complete: false,
              cost: { usd: 0, state: "none", unpricedTokens: 0 },
            }),
          },
        ],
      }),
    );
    expect(screen.getAllByLabelText(/can be higher/).length).toBeGreaterThan(1);
    expect(screen.getAllByLabelText(UNCONFIRMED).length).toBeGreaterThan(0);
    chooseMetric("Cost");
    // The runtime list shows no confirmed amount for the unconfirmed zero.
    expect(
      within(screen.getByRole("list", { name: "By runtime" })).queryByText("$0.00"),
    ).toBeNull();
  });

  test("explains a missing price apart from missing counts", async () => {
    const tokens = { input: 11, cacheRead: 0, cacheWrite: 0, output: 0, processed: 11 };
    const unpriced = figure({
      tokens,
      sessions: 1,
      cost: { usd: 0, state: "unavailable", unpricedTokens: 11 },
    });
    await renderAfterInitialRead(async () =>
      report({
        totals: unpriced,
        byRuntime: [{ runtime: "claude", figure: unpriced }],
        periods: [
          {
            start: "2026-11-20",
            end: "2026-11-20",
            runtimes: [{ runtime: "claude", figure: unpriced }],
          },
        ],
      }),
    );
    chooseMetric("Cost");
    expect(
      screen.getAllByLabelText("The rate catalog lists no rate for this usage.").length,
    ).toBeGreaterThan(1);
    expect(screen.queryByLabelText(NO_COUNTS)).toBeNull();
  });

  test("breaks the usage down by model, project, and day", async () => {
    await renderAfterInitialRead(async () => report());
    expect(screen.getByText("claude-opus-5-5")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Project" }));
    expect(screen.getByText("openducktor")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Day" }));
    const rows = screen.getAllByRole("row").map((row) => row.textContent);
    // Newest first, with the known total and the other metric.
    expect(rows[1]).toContain("Nov 21");
    expect(rows[2]).toContain("Nov 20");
    expect(rows[1]).toContain("$12.50");
  });

  test("omits disabled and unconfigured runtimes from progress rows", async () => {
    const runtimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: true, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const progress: ProgressChannel = { listener: null };
    jest.useFakeTimers();
    try {
      renderPage(() => new Promise<UsageReport>(() => {}), progress, runtimes);
      await act(() =>
        progress.listener?.({
          phase: "preparing",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T09:59:59.000Z",
          runtimes: [],
        }),
      );
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getAllByText("Finding sessions…")).toHaveLength(1);
      expect(screen.getByText("Claude Code")).toBeTruthy();
      expect(screen.queryByText("Codex")).toBeNull();
      expect(screen.queryByText("OpenCode")).toBeNull();
      expect(screen.queryByText("Antigravity")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("omits disabled and unconfigured runtimes from the runtime menu", async () => {
    const runtimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: true, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const read = await renderAfterInitialRead(
      async ({ runtime }) =>
        runtime === "claude" ? report({ totals: figure({ sessions: 3 }) }) : report(),
      runtimes,
    );

    fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
    expect(await screen.findByRole("option", { name: /All runtimes/ })).toBeTruthy();
    const claudeOption = screen.getByRole("option", { name: /Claude Code/ });
    expect(claudeOption).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Codex/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /OpenCode/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /Antigravity/ })).toBeNull();
    fireEvent.click(claudeOption);
    expect(await screen.findByText("3 sessions · $12.50")).toBeTruthy();
    expect(read.mock.calls.at(-1)?.[0].runtime).toBe("claude");
  });

  test("shows an empty state without Sources and disables the runtime menu when no runtime is enabled", async () => {
    const noneEnabled = configuredRuntimes({
      claude: { enabled: false, executablePath: "/bin/claude" },
      codex: { enabled: true, executablePath: "" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    await renderAfterInitialRead(
      async () =>
        report({
          totals: emptyFigure(),
          periods: [],
          byRuntime: [],
          byModel: [],
          byProject: [],
          coverage: [],
        }),
      noneEnabled,
    );
    expect(screen.getByText("No runtimes enabled")).toBeTruthy();
    expect(screen.queryByText("Sources")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Runtime" }).disabled).toBe(true);
  });

  test("falls back to All runtimes when the selected runtime is disabled", async () => {
    const initialRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: true, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const nextRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    jest.useFakeTimers();
    let rerenderWithRuntimes: (next: AgentRuntimes) => void = () => {};
    let read: ReturnType<typeof mock<(input: UsageReportReadInput) => Promise<UsageReport>>>;
    try {
      const rendered = renderPage(
        async ({ runtime }) =>
          runtime === "codex" ? report({ totals: figure({ sessions: 2 }) }) : report(),
        { listener: null },
        initialRuntimes,
      );
      read = rendered.read;
      rerenderWithRuntimes = rendered.rerenderWithRuntimes;
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }

    fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
    fireEvent.click(await screen.findByRole("option", { name: /Codex/ }));
    expect(await screen.findByText("2 sessions · $12.50")).toBeTruthy();
    expect(read.mock.calls.at(-1)?.[0].runtime).toBe("codex");

    jest.useFakeTimers();
    try {
      act(() => {
        rerenderWithRuntimes(nextRuntimes);
      });
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }
    expect(screen.getByText("4 sessions · $12.50")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Runtime" }).textContent).toContain("All runtimes");
  });

  test("discards cached report and refetches when a fresh settings snapshot disables a runtime", async () => {
    const initialRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: true, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const nextRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    let snapshot = createSettingsSnapshotFixture({ agentRuntimes: initialRuntimes });
    let finishSecondRead: (value: UsageReport) => void = () => {};
    let readCount = 0;
    const usageReportRead = mock(async (_input: UsageReportReadInput) => {
      readCount += 1;
      if (readCount === 1) {
        return report({
          byRuntime: [
            { runtime: "claude", figure: figure({ sessions: 3 }) },
            { runtime: "codex", figure: figure({ sessions: 1 }) },
          ],
          coverage: [
            { runtime: "claude", state: "complete", issues: [] },
            { runtime: "codex", state: "complete", issues: [] },
          ],
        });
      }
      return new Promise<UsageReport>((resolve) => {
        finishSecondRead = resolve;
      });
    });
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot: mock(async () => snapshot),
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });

    jest.useFakeTimers();
    try {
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
      // Wait for settings snapshot, then for the initial usage read and skeleton hold.
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(
        within(screen.getByRole("list", { name: "By runtime" })).getByText("Codex"),
      ).toBeTruthy();
      expect(usageReportRead).toHaveBeenCalledTimes(1);

      // A separate settings read arrives (for example after another client disabled Codex).
      snapshot = createSettingsSnapshotFixture({ agentRuntimes: nextRuntimes });
      await act(async () => {
        await connection.queryClient.invalidateQueries({
          queryKey: settingsSnapshotQueryOptions().queryKey,
        });
      });
      await flushQueryResult();

      // The old report with Codex must not remain on screen while the new report loads.
      expect(screen.queryByRole("list", { name: "By runtime" })).toBeNull();
      expect(usageReportRead).toHaveBeenCalledTimes(2);

      finishSecondRead(
        report({
          byRuntime: [{ runtime: "claude", figure: figure({ sessions: 3 }) }],
          coverage: [{ runtime: "claude", state: "complete", issues: [] }],
        }),
      );
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }

    const runtimeList = within(screen.getByRole("list", { name: "By runtime" }));
    expect(runtimeList.getByText("Claude Code")).toBeTruthy();
    expect(runtimeList.queryByText("Codex")).toBeNull();
  });

  test("disables Refresh and skips usage reads while runtime settings are still loading", async () => {
    const usageReportRead = mock(async () => report());
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot: mock(() => new Promise<never>(() => {})),
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });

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

    const refreshButton = screen.getByRole<HTMLButtonElement>("button", { name: "Refreshing" });
    expect(refreshButton.disabled).toBe(true);
    fireEvent.click(refreshButton);
    await act(async () => {});
    expect(usageReportRead).not.toHaveBeenCalled();
  });

  test("handles repeated settings snapshot failures on Retry without unhandled rejections", async () => {
    let snapshotCalls = 0;
    const workspaceGetSettingsSnapshot = mock(async () => {
      snapshotCalls += 1;
      if (snapshotCalls <= 2) throw new Error("Host settings unavailable.");
      return createSettingsSnapshotFixture({ agentRuntimes: configuredRuntimes() });
    });
    const usageReportRead = mock(async () => report());
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot,
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });
    let unhandledCount = 0;
    const onUnhandledRejection = () => {
      unhandledCount += 1;
    };
    process.on("unhandledRejection", onUnhandledRejection);
    jest.useFakeTimers();

    try {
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

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByText("Host settings unavailable.")).toBeTruthy();
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" }).disabled).toBe(
        true,
      );
      expect(usageReportRead).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(workspaceGetSettingsSnapshot).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Host settings unavailable.")).toBeTruthy();
      expect(unhandledCount).toBe(0);
      expect(usageReportRead).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await flushQueryResult();
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByText("Processed tokens")).toBeTruthy();
      expect(usageReportRead).toHaveBeenCalledTimes(1);
      jest.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandledCount).toBe(0);
    } finally {
      jest.useRealTimers();
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  test("discards progress of a disabled runtime when settings refresh during a first read", async () => {
    const initialRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: true, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const nextRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    let snapshot = createSettingsSnapshotFixture({ agentRuntimes: initialRuntimes });
    const progress: ProgressChannel = { listener: null };
    const usageReportRead = mock(() => new Promise<UsageReport>(() => {}));
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot: mock(async () => snapshot),
        usageReportRead,
      },
      subscribeUsageProgress: async (listener) => {
        progress.listener = listener;
        return () => {
          progress.listener = null;
        };
      },
    });
    const connection = createTestClientConnection({ host });

    jest.useFakeTimers();
    try {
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

      await flushQueryResult();
      await flushQueryResult();
      await act(() =>
        progress.listener?.({
          phase: "reading",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T10:00:00.000Z",
          runtimes: [
            { runtime: "claude", progress: 0.5, done: false, sessions: { done: 2, total: 4 } },
            { runtime: "codex", progress: 0.6, done: false, sessions: { done: 3, total: 5 } },
          ],
        }),
      );
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByRole("progressbar", { name: "Claude Code history read" })).toBeTruthy();
      expect(screen.getByRole("progressbar", { name: "Codex history read" })).toBeTruthy();
      expect(screen.getByText("of 9")).toBeTruthy();

      // Disable Codex through a fresh settings snapshot while the first read is active.
      snapshot = createSettingsSnapshotFixture({ agentRuntimes: nextRuntimes });
      await act(async () => {
        await connection.queryClient.invalidateQueries({
          queryKey: settingsSnapshotQueryOptions().queryKey,
        });
      });
      await flushQueryResult();

      // Previous progress containing Codex must disappear immediately.
      expect(screen.queryByRole("progressbar", { name: "Codex history read" })).toBeNull();
      expect(screen.queryByText("Reading your agent history")).toBeNull();
      expect(usageReportRead).toHaveBeenCalledTimes(2);

      // Even if a trailing progress event still names Codex, only Claude Code is shown and summed.
      await act(() =>
        progress.listener?.({
          phase: "reading",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T10:00:01.000Z",
          runtimes: [
            { runtime: "claude", progress: 0.5, done: false, sessions: { done: 2, total: 4 } },
            { runtime: "codex", progress: 0.8, done: false, sessions: { done: 4, total: 5 } },
          ],
        }),
      );
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByRole("progressbar", { name: "Claude Code history read" })).toBeTruthy();
      expect(screen.queryByRole("progressbar", { name: "Codex history read" })).toBeNull();
      expect(screen.getByText("of 4")).toBeTruthy();
      expect(screen.queryByText("of 9")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("refreshes runtime settings on Refresh and clears a runtime disabled by another process", async () => {
    const initialRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: true, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const nextRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    let snapshot = createSettingsSnapshotFixture({ agentRuntimes: initialRuntimes });
    const workspaceGetSettingsSnapshot = mock(async () => snapshot);
    const usageReportRead = mock(async ({ runtime }: UsageReportReadInput) => {
      if (runtime === "codex") {
        return report({
          totals: figure({ sessions: 2 }),
          byRuntime: [{ runtime: "codex", figure: figure({ sessions: 2 }) }],
          coverage: [{ runtime: "codex", state: "complete", issues: [] }],
        });
      }
      return report({
        totals: figure({ sessions: 3 }),
        byRuntime: [{ runtime: "claude", figure: figure({ sessions: 3 }) }],
        coverage: [{ runtime: "claude", state: "complete", issues: [] }],
      });
    });
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot,
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });

    jest.useFakeTimers();
    try {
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

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }

    // Select Codex while it is still enabled.
    fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
    fireEvent.click(await screen.findByRole("option", { name: /Codex/ }));
    expect(await screen.findByText("2 sessions · $12.50")).toBeTruthy();
    expect(usageReportRead.mock.calls.map((call) => call[0].runtime)).toEqual([null, "codex"]);

    // Another process disables Codex in shared settings without invalidating this client's cache.
    snapshot = createSettingsSnapshotFixture({ agentRuntimes: nextRuntimes });

    jest.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await flushQueryResult();
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }

    expect(workspaceGetSettingsSnapshot).toHaveBeenCalledTimes(2);
    expect(usageReportRead.mock.calls.map((call) => [call[0].runtime, call[0].refresh])).toEqual([
      [null, undefined],
      ["codex", undefined],
      [null, true],
    ]);
    expect(screen.getByRole("button", { name: "Runtime" }).textContent).toContain("All runtimes");
    const runtimeList = within(screen.getByRole("list", { name: "By runtime" }));
    expect(runtimeList.getByText("Claude Code")).toBeTruthy();
    expect(runtimeList.queryByText("Codex")).toBeNull();

    // A later ordinary range change does not carry the one-shot refresh flag.
    jest.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }
    expect(usageReportRead).toHaveBeenCalledTimes(4);
    expect(usageReportRead.mock.calls[3]?.[0]).toEqual({
      range: { kind: "last_7_days" },
      runtime: null,
    });
  });

  test("refreshes runtime settings on Retry after a disabled-runtime read error", async () => {
    const initialRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: true, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const nextRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    let codexDisabled = false;
    const workspaceGetSettingsSnapshot = mock(async () =>
      createSettingsSnapshotFixture({
        agentRuntimes: codexDisabled ? nextRuntimes : initialRuntimes,
      }),
    );
    const usageReportRead = mock(async ({ runtime }: UsageReportReadInput) => {
      if (runtime === "codex" && codexDisabled) {
        throw new Error("Codex is disabled or not configured.");
      }
      if (runtime === "codex") {
        return report({
          totals: figure({ sessions: 2 }),
          byRuntime: [{ runtime: "codex", figure: figure({ sessions: 2 }) }],
          coverage: [{ runtime: "codex", state: "complete", issues: [] }],
        });
      }
      return report({
        totals: figure({ sessions: 3 }),
        byRuntime: [{ runtime: "claude", figure: figure({ sessions: 3 }) }],
        coverage: [{ runtime: "claude", state: "complete", issues: [] }],
      });
    });
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot,
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });

    jest.useFakeTimers();
    try {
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

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }

    fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
    fireEvent.click(await screen.findByRole("option", { name: /Codex/ }));
    expect(await screen.findByText("2 sessions · $12.50")).toBeTruthy();

    // Another process disables Codex; switching range fails against the host.
    codexDisabled = true;
    fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
    expect(await screen.findByText("Codex is disabled or not configured.")).toBeTruthy();

    jest.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await flushQueryResult();
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
    } finally {
      jest.useRealTimers();
    }

    expect(workspaceGetSettingsSnapshot).toHaveBeenCalledTimes(2);
    expect(usageReportRead.mock.calls.map((call) => [call[0].runtime, call[0].refresh])).toEqual([
      [null, undefined],
      ["codex", undefined],
      ["codex", undefined],
      [null, true],
    ]);
    expect(screen.queryByText("Codex is disabled or not configured.")).toBeNull();
    expect(screen.getByRole("button", { name: "Runtime" }).textContent).toContain("All runtimes");
    const runtimeList = within(screen.getByRole("list", { name: "By runtime" }));
    expect(runtimeList.getByText("Claude Code")).toBeTruthy();
    expect(runtimeList.queryByText("Codex")).toBeNull();
  });

  test("keeps refresh: true on automatic reconnect retry after runtime eligibility changes", async () => {
    const initialRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: true, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    const nextRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "/bin/codex" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    let snapshot = createSettingsSnapshotFixture({ agentRuntimes: initialRuntimes });
    let readCalls = 0;
    const usageReportRead = mock(async ({ refresh }: UsageReportReadInput) => {
      readCalls += 1;
      if (readCalls === 1) {
        return report({
          totals: figure({ sessions: 1 }),
          byRuntime: [
            { runtime: "claude", figure: figure({ sessions: 1 }) },
            { runtime: "codex", figure: figure({ sessions: 1 }) },
          ],
          coverage: [
            { runtime: "claude", state: "complete", issues: [] },
            { runtime: "codex", state: "complete", issues: [] },
          ],
        });
      }
      if (readCalls === 2) {
        onlineManager.setOnline(false);
        throw new RemoteConnectionError({
          code: "unavailable",
          message: "Connection lost.",
          nextAction: "Retry.",
        });
      }
      const sessions = refresh ? 3 : 1;
      return report({
        totals: figure({ sessions }),
        byRuntime: [{ runtime: "claude", figure: figure({ sessions }) }],
        coverage: [{ runtime: "claude", state: "complete", issues: [] }],
      });
    });
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot: mock(async () => snapshot),
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });

    jest.useFakeTimers();
    try {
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

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByText("1 session · $12.50")).toBeTruthy();

      // Another process disables Codex; Refresh fires, loses connection on first attempt, then reconnects.
      snapshot = createSettingsSnapshotFixture({ agentRuntimes: nextRuntimes });
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await flushQueryResult();
      await flushQueryResult();
      await flushQueryResult();
      expect(usageReportRead).toHaveBeenCalledTimes(2);

      // Reconnecting resumes the paused query; the retry must still carry refresh: true.
      act(() => {
        onlineManager.setOnline(true);
      });
      // TanStack Query's default retryDelay is 1000ms for the first retry.
      advanceClock(1_000);
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);

      expect(usageReportRead.mock.calls.map((call) => [call[0].runtime, call[0].refresh])).toEqual([
        [null, undefined],
        [null, true],
        [null, true],
      ]);
      expect(screen.getByText("3 sessions · $12.50")).toBeTruthy();

      // A later ordinary range change omits the refresh flag.
      fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(usageReportRead.mock.calls[3]?.[0]).toEqual({
        range: { kind: "last_7_days" },
        runtime: null,
      });
    } finally {
      onlineManager.setOnline(true);
      jest.useRealTimers();
    }
  });

  test("clears a stale refresh settings error when the user changes date range", async () => {
    const enabledRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    let snapshotCalls = 0;
    const workspaceGetSettingsSnapshot = mock(async () => {
      snapshotCalls += 1;
      if (snapshotCalls === 2) throw new Error("Settings endpoint temporarily unavailable.");
      return createSettingsSnapshotFixture({ agentRuntimes: enabledRuntimes });
    });
    const usageReportRead = mock(async ({ range }: UsageReportReadInput) =>
      report({
        totals: figure({ sessions: range.kind === "last_7_days" ? 4 : 1 }),
        byRuntime: [
          { runtime: "claude", figure: figure({ sessions: range.kind === "last_7_days" ? 4 : 1 }) },
        ],
        coverage: [{ runtime: "claude", state: "complete", issues: [] }],
      }),
    );
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot,
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });

    jest.useFakeTimers();
    try {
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

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByText("1 session · $12.50")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await flushQueryResult();
      expect(screen.getByText(/Settings endpoint temporarily unavailable\./)).toBeTruthy();

      // Switching to another range clears the stale refresh failure banner.
      fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
      await flushQueryResult();
      expect(screen.queryByText(/Settings endpoint temporarily unavailable\./)).toBeNull();
      expect(screen.getByText("4 sessions · $12.50")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test("ignores a superseded settings refresh when the user changes range while it is in flight", async () => {
    const enabledRuntimes = configuredRuntimes({
      claude: { enabled: true, executablePath: "/bin/claude" },
      codex: { enabled: false, executablePath: "" },
      opencode: { enabled: false, executablePath: "" },
      antigravity: { enabled: false, executablePath: "" },
    });
    let snapshotCalls = 0;
    let rejectPendingSnapshot: ((error: Error) => void) | null = null;
    const workspaceGetSettingsSnapshot = mock(async () => {
      snapshotCalls += 1;
      if (snapshotCalls === 2) {
        return await new Promise<ReturnType<typeof createSettingsSnapshotFixture>>(
          (_resolve, reject) => {
            rejectPendingSnapshot = reject;
          },
        );
      }
      return createSettingsSnapshotFixture({ agentRuntimes: enabledRuntimes });
    });
    const usageReportRead = mock(async ({ range }: UsageReportReadInput) =>
      report({
        totals: figure({ sessions: range.kind === "last_7_days" ? 5 : 1 }),
        byRuntime: [
          { runtime: "claude", figure: figure({ sessions: range.kind === "last_7_days" ? 5 : 1 }) },
        ],
        coverage: [{ runtime: "claude", state: "complete", issues: [] }],
      }),
    );
    const host = createTestHostConnection({
      client: {
        runtimeDefinitionsList: mock(async () => []),
        workspaceGetSettingsSnapshot,
        usageReportRead,
      },
      subscribeUsageProgress: async () => () => {},
    });
    const connection = createTestClientConnection({ host });

    jest.useFakeTimers();
    try {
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

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByText("1 session · $12.50")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await flushQueryResult();
      expect(rejectPendingSnapshot).not.toBeNull();

      // Switch range before the settings refresh fails; the late failure must not appear.
      fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
      await flushQueryResult();
      expect(screen.getByText("5 sessions · $12.50")).toBeTruthy();

      act(() => {
        rejectPendingSnapshot?.(new Error("Superseded refresh failure."));
      });
      await flushQueryResult();
      expect(screen.queryByText(/Superseded refresh failure\./)).toBeNull();
      expect(usageReportRead.mock.calls.map((call) => call[0])).toEqual([
        { range: { kind: "last_30_days" }, runtime: null },
        { range: { kind: "last_7_days" }, runtime: null },
      ]);
    } finally {
      jest.useRealTimers();
    }
  });
});
