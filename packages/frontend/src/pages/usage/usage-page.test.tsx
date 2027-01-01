import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, jest, mock, test } from "bun:test";
import {
  type AggregateUsageReport,
  defaultRuntimeProfileFromSetting,
  type RunnersListResult,
  type UsageReport,
  type UsageReportReadInput,
} from "@openducktor/contracts";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MINIMUM_LOADER_MS } from "@openducktor/frontend-core/lib/use-minimum-loader";
import {
  advanceClock,
  configuredRuntimes,
  emptyFigure,
  figure,
  flushQueryResult,
  type ProgressChannel,
  renderAfterInitialRead,
  renderPage,
  renderPageWithAppRuntime,
  report,
} from "./usage-page.test-support";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";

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

  test.each([
    { change: "the server restarts", hostInstanceId: "next-host", instanceId: "test-runner" },
    { change: "the runner restarts", hostInstanceId: "host", instanceId: "next-runner" },
  ])("reads the report again when $change", async ({ hostInstanceId, instanceId }) => {
    jest.useFakeTimers();
    try {
      let sessions = 4;
      const { queryClient } = renderPage(async () => report({ totals: figure({ sessions }) }));
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      expect(screen.getByText("4 sessions · $12.50")).toBeTruthy();
      sessions = 7;
      // React can receive the final online list without rendering the intermediate offline state.
      const list = testRunnersList();
      list.runners[0]!.instanceId = instanceId;
      queryClient.setQueryData(runnerQueryKeys.list, { ...list, hostInstanceId, revision: 2 });
      advanceClock(1);
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      expect(screen.getByText("7 sessions · $12.50")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test("keeps the report on a registry change that cannot affect it", async () => {
    jest.useFakeTimers();
    try {
      const { queryClient, read } = renderPage(async () => report());
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      // A new registration token gives the list a new revision.
      queryClient.setQueryData(runnerQueryKeys.list, { ...testRunnersList(), revision: 1 });
      await flushQueryResult();
      expect(read).toHaveBeenCalledTimes(1);
      expect(screen.getByText("4 sessions · $12.50")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Runner" })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("reads the report again when an offline runner joins the registry", async () => {
    jest.useFakeTimers();
    try {
      const { queryClient, read } = renderPage(async () => report());
      await flushQueryResult();
      const list = testRunnersList();
      const studio = { ...list.runners[0]!, kind: "remote" as const, displayName: "Studio" };
      list.runners.push({
        ...studio,
        runnerId: crypto.randomUUID(),
        status: "offline",
        instanceId: null,
      });
      queryClient.setQueryData(runnerQueryKeys.list, { ...list, revision: 1 });
      await flushQueryResult();
      await flushQueryResult();
      await flushQueryResult();
      expect(read).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: "Runner" }).textContent).toBe("All runners");
    } finally {
      jest.useRealTimers();
    }
  });

  test.each([
    { change: "only the final online list arrives", skipped: false },
    { change: "one render joins the offline and online lists", skipped: true },
  ])("reads an incomplete report once more when $change", async ({ skipped }) => {
    jest.useFakeTimers();
    try {
      const runnerId = crypto.randomUUID();
      const missing: AggregateUsageReport["missing"] = [
        { runnerId, displayName: "Studio", status: "offline", message: "Runner offline" },
      ];
      const { read, connection, runnerEvents } = renderPage(
        async () => report(),
        { listener: null },
        configuredRuntimes(),
        missing,
      );
      const { queryClient } = connection;
      // The client never sees the offline state: its list shows Studio online all the time.
      const seeded = queryClient.getQueryData<RunnersListResult>(runnerQueryKeys.list)!;
      const list = {
        ...seeded,
        revision: 1,
        runners: seeded.runners.map((row) => ({ ...row, status: "online" as const })),
      };
      queryClient.setQueryData(runnerQueryKeys.list, list);
      await act(() => connection.runnerChanges.list());
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      expect(screen.getByText(/^Studio is offline/)).toBeTruthy();
      expect(read).toHaveBeenCalledTimes(1);

      const send = (revision: number, runners: RunnersListResult["runners"] = list.runners) =>
        runnerEvents.listener?.({
          channel: "openducktor://runners-changed",
          payload: { ...list, runners, revision, bindingsChanged: false },
        });
      missing.length = 0;
      await act(async () => {
        if (skipped) await send(2, seeded.runners);
        await send(skipped ? 3 : 4);
      });
      await flushQueryResult();
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[1]?.[0]).toMatchObject({ refresh: true });
      expect(screen.queryByText(/^Studio is offline/)).toBeNull();

      await act(async () => send(5));
      await flushQueryResult();
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  test("explains which offline runner is missing from the totals", async () => {
    jest.useFakeTimers();
    try {
      renderPage(async () => report(), { listener: null }, configuredRuntimes(), [
        {
          runnerId: crypto.randomUUID(),
          displayName: "Studio",
          status: "offline",
          message: "Runner Studio is offline. Reconnect the runner and try again.",
        },
      ]);
      // The usage sources of the online runner load before the report.
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      expect(
        screen.getByText("Studio is offline. Reconnect this runner to include its usage."),
      ).toBeTruthy();
      expect(screen.getByText("Processed tokens")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test("one alert names the offline runners and keeps the reason for a failed read", async () => {
    const offline = (displayName: string) => ({
      runnerId: crypto.randomUUID(),
      displayName,
      status: "offline" as const,
      message: "Runner offline",
    });
    renderPage(async () => report(), { listener: null }, configuredRuntimes(), [
      offline("Laptop"),
      offline("Studio"),
      {
        runnerId: crypto.randomUUID(),
        displayName: "VPS",
        status: "online",
        message: "Cannot read usage history.",
      },
    ]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Laptop and Studio are offline");
    expect(alert.textContent).toContain("VPS · Cannot read usage history.");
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
      advanceClock(MINIMUM_LOADER_MS);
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

  test("explains a partial day total only while that day shows", async () => {
    const known = figure({ cost: { usd: 12.5, state: "complete", unpricedTokens: 0 } });
    const days = Array.from({ length: 12 }, (_, index) => {
      const day = `2026-11-${String(10 + index).padStart(2, "0")}`;
      // Only the oldest day, which Show all reveals, has a partial total.
      const dayFigure = index === 0 ? figure({ complete: false }) : known;
      return {
        start: day,
        end: day,
        runtimes: [{ runtime: "claude" as const, figure: dayFigure }],
      };
    });
    await renderAfterInitialRead(async () =>
      report({ range: { start: "2026-11-10", end: "2026-11-21" }, periods: days }),
    );
    fireEvent.click(screen.getByRole("radio", { name: "Day" }));
    const footnote = () => screen.queryByText(/^\* Total of the known values/);
    expect(footnote()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Show all 12/ }));

    expect(footnote()).toBeTruthy();
  });

  test("renders named source progress rows during a cold first read before any report resolves", async () => {
    const progress: ProgressChannel = { listener: null };
    const availableSources = [
      { id: "runner-a:codex", runtimeKind: "codex" as const, runtimeProfileNames: ["Codex"] },
      { id: "runner-a:work", runtimeKind: "codex" as const, runtimeProfileNames: ["Work"] },
    ];
    jest.useFakeTimers();
    try {
      renderPage(() => new Promise<UsageReport>(() => {}), progress);
      await act(() =>
        progress.listener?.({
          phase: "preparing",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T09:59:59.000Z",
          runtimes: [],
          availableSources,
        }),
      );
      advanceClock(MINIMUM_LOADER_MS);
      expect(screen.getByText("Codex")).toBeTruthy();
      expect(screen.getByText("Codex · Work")).toBeTruthy();
      expect(screen.getAllByText("Finding sessions…")).toHaveLength(2);

      await act(() =>
        progress.listener?.({
          phase: "reading",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T10:00:00.000Z",
          runtimes: [
            { runtime: "codex", progress: 0.5, done: false, sessions: { done: 2, total: 4 } },
          ],
          sources: [
            {
              source: "runner-a:work",
              progress: 0.5,
              done: false,
              sessions: { done: 2, total: 4 },
            },
          ],
          availableSources,
        }),
      );
      expect(screen.getByText("Codex")).toBeTruthy();
      expect(screen.getByText("Codex · Work")).toBeTruthy();
      expect(screen.getByText("2 of 4 sessions")).toBeTruthy();
      expect(screen.getByText("No history")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test("shows each runtime once across runners, and reads one runner on selection", async () => {
    const studio = { runnerId: crypto.randomUUID(), displayName: "Studio", figure: figure() };
    const sourceOf = (runnerId: string) => `${runnerId}:claude`;
    const ids = [TEST_RUNNER_ID, studio.runnerId].map(sourceOf);
    jest.useFakeTimers();
    try {
      const { read } = renderPage(
        async () =>
          report({
            sources: ids.map((id) => ({
              id,
              runtimeKind: "claude",
              runtimeProfileNames: ["Claude"],
            })),
            bySource: ids.map((source) => ({ source, figure: figure() })),
            byProject: [
              { id: "repo", label: "openducktor", figure: figure() },
              { id: `${studio.runnerId}:app`, label: "app", figure: figure() },
            ],
            sourceCoverage: ids.map((source, index) => ({
              source,
              state: index === 0 ? "complete" : "no_history",
              issues: [],
            })),
          }),
        { listener: null },
        configuredRuntimes(),
        [],
        [studio],
      );
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      const overview = within(screen.getByRole("region", { name: "Overview" }));
      expect(overview.getAllByText("Claude Code")).toHaveLength(1);
      const coverage = within(screen.getByRole("region", { name: "Sources" }));
      expect(coverage.getByText("This computer")).toBeTruthy();
      expect(coverage.getByText("Studio")).toBeTruthy();
      expect(coverage.getByText("No history")).toBeTruthy();

      fireEvent.click(screen.getByRole("radio", { name: "Runner" }));
      const rows = screen.getAllByRole("row").map((row) => row.textContent);
      expect(rows[1]).toContain("This computerClaude Code");
      expect(rows[2]).toContain("StudioClaude Code");

      fireEvent.click(screen.getByRole("radio", { name: "Project" }));
      const projects = screen.getAllByRole("row").map((row) => row.textContent);
      expect(projects[1]).toStartWith("1openducktor4 sessions");
      expect(projects[2]).toStartWith("2appStudio4 sessions");

      fireEvent.click(screen.getByRole("button", { name: "Runner" }));
      fireEvent.click(screen.getByRole("option", { name: "Studio Online" }));
      await flushQueryResult();
      expect(read.mock.calls.at(-1)?.[0].targetRunnerId).toBe(studio.runnerId);
    } finally {
      jest.useRealTimers();
    }
  });

  test("shows the ready runners while a slow one reads, then adds it in place", async () => {
    const vps = { runnerId: crypto.randomUUID(), displayName: "VPS", figure: figure() };
    let finish = (_report: UsageReport): void => {};
    jest.useFakeTimers();
    try {
      const { read } = renderPage(
        () => new Promise<UsageReport>((resolve) => (finish = resolve)),
        { listener: null },
        configuredRuntimes(),
        [],
        [vps],
        () => ({
          report: report(),
          incomplete: true,
          contributors: [TEST_RUNNER_ID],
          missing: [],
          pending: [{ runnerId: vps.runnerId, displayName: "VPS" }],
          byRunner: [{ runnerId: TEST_RUNNER_ID, figure: figure() }],
        }),
      );
      await flushQueryResult();
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      expect(screen.getByText("4 sessions · $12.50")).toBeTruthy();
      expect(screen.getByText("Reading VPS…")).toBeTruthy();
      // Its tab and its Sources line are there from the start, so nothing moves later.
      expect(screen.getByRole("radio", { name: "Runner" })).toBeTruthy();
      const sources = within(screen.getByRole("region", { name: "Sources" }));
      expect(sources.getByText("Reading history…")).toBeTruthy();
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0]?.[0].refresh).toBeUndefined();

      finish(report({ totals: figure({ sessions: 9 }) }));
      await flushQueryResult();
      expect(screen.getByText("9 sessions · $12.50")).toBeTruthy();
      expect(screen.queryByText(/^Reading/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("clears an obsolete source selection on Refresh and reloads All runtimes", async () => {
    const runtimes = configuredRuntimes();
    const codexDefault = defaultRuntimeProfileFromSetting("codex", runtimes.codex);
    const codexWork = { ...codexDefault, id: "codex-work", name: "Work", loginFolder: "/tmp/work" };
    let profiles = [codexDefault, codexWork];
    const activeSources = () =>
      profiles
        .filter((profile) => profile.enabled)
        .map((profile) => ({
          id: `${profile.id}-source`,
          runtimeKind: profile.runtimeKind,
          runtimeProfileNames: [profile.name],
        }));
    const read = mock(async (_input: UsageReportReadInput) => report({ sources: activeSources() }));

    // One fake clock for the whole flow, so each query result and the skeleton hold update the
    // page inside act.
    jest.useFakeTimers();
    try {
      renderPageWithAppRuntime({
        workspaceGetSettingsSnapshot: async () =>
          createSettingsSnapshotFixture({
            agentRuntimes: runtimes,
            runtimeProfiles: profiles,
            usageSources: activeSources(),
          }),
        usageReportRead: read,
      });
      await flushQueryResult();
      advanceClock(1);
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      expect(screen.getByText("Processed tokens")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
      fireEvent.click(screen.getByText("Codex · Work"));
      await flushQueryResult();
      expect(read.mock.calls.at(-1)?.[0].usageSourceId).toBe(`${TEST_RUNNER_ID}:codex-work-source`);

      profiles = [codexDefault, { ...codexWork, enabled: false }];
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await flushQueryResult();
      advanceClock(1);
      await flushQueryResult();
      advanceClock(MINIMUM_LOADER_MS);
      expect(read.mock.calls.at(-1)?.[0]).toEqual({
        range: { kind: "last_30_days" },
        runtime: null,
        refresh: true,
      });
      expect(screen.getByRole("button", { name: "Runtime" }).textContent).toContain("All runtimes");
    } finally {
      jest.useRealTimers();
    }
  });
});
