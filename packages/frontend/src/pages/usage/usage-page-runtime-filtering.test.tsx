import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, jest, mock, test } from "bun:test";
import type { AgentRuntimes, UsageReport, UsageReportReadInput } from "@openducktor/contracts";
import { runtimeDefinitionsQueryOptions } from "@openducktor/frontend-core/queries/runtime";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { notifyManager, onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { SKELETON_MIN_MS } from "./use-skeleton-hold";
import {
  advanceClock,
  configuredRuntimes,
  emptyFigure,
  enabledOnlyRuntimes,
  figure,
  flushQueryResult,
  type ProgressChannel,
  renderAfterInitialRead,
  renderPage,
  renderPageWithAppRuntime,
  report,
} from "./usage-page.test-support";

describe("UsagePage runtime filtering and refresh", () => {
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
    const initialRuntimes = enabledOnlyRuntimes("claude", "codex");
    const nextRuntimes = enabledOnlyRuntimes("claude");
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
    const initialRuntimes = enabledOnlyRuntimes("claude", "codex");
    const nextRuntimes = enabledOnlyRuntimes("claude");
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
    jest.useFakeTimers();
    try {
      const { connection } = renderPageWithAppRuntime({
        workspaceGetSettingsSnapshot: mock(async () => snapshot),
        usageReportRead,
      });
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
    const { connection } = renderPageWithAppRuntime({
      workspaceGetSettingsSnapshot: mock(() => new Promise<never>(() => {})),
      usageReportRead,
    });
    // The runtime definitions read ends while the settings read stays pending. Let it update the
    // page inside act.
    await act(async () => {
      await connection.queryClient.ensureQueryData(runtimeDefinitionsQueryOptions());
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });

    const refreshButton = screen.getByRole<HTMLButtonElement>("button", { name: "Refreshing" });
    expect(refreshButton.disabled).toBe(true);
    fireEvent.click(refreshButton);
    // The runtime definitions read ends, and TanStack Query renders it on its next notify tick.
    await act(async () => {
      await connection.queryClient.ensureQueryData(runtimeDefinitionsQueryOptions());
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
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
    let unhandledCount = 0;
    const onUnhandledRejection = () => {
      unhandledCount += 1;
    };
    process.on("unhandledRejection", onUnhandledRejection);
    jest.useFakeTimers();

    try {
      renderPageWithAppRuntime({ workspaceGetSettingsSnapshot, usageReportRead });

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
    const initialRuntimes = enabledOnlyRuntimes("claude", "codex");
    const nextRuntimes = enabledOnlyRuntimes("claude");
    let snapshot = createSettingsSnapshotFixture({ agentRuntimes: initialRuntimes });
    const progress: ProgressChannel = { listener: null };
    const usageReportRead = mock(() => new Promise<UsageReport>(() => {}));

    jest.useFakeTimers();
    try {
      const { connection } = renderPageWithAppRuntime({
        workspaceGetSettingsSnapshot: mock(async () => snapshot),
        usageReportRead,
        progress,
      });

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

  test("does not resurrect prior progress when toggling a runtime off and back on during an active read", async () => {
    const bothEnabled = enabledOnlyRuntimes("claude", "codex");
    const claudeOnly = enabledOnlyRuntimes("claude");
    const progress: ProgressChannel = { listener: null };
    jest.useFakeTimers();
    try {
      const { rerenderWithRuntimes } = renderPage(
        () => new Promise<UsageReport>(() => {}),
        progress,
        bothEnabled,
      );
      await flushQueryResult();
      await act(() =>
        progress.listener?.({
          phase: "reading",
          summarized: 0,
          first: true,
          startedAt: "2026-11-21T10:00:00.000Z",
          runtimes: [
            { runtime: "claude", progress: 0.9, done: false, sessions: { done: 9, total: 10 } },
            { runtime: "codex", progress: 0.9, done: false, sessions: { done: 9, total: 10 } },
          ],
        }),
      );
      advanceClock(SKELETON_MIN_MS);
      expect(screen.getByText("of 20")).toBeTruthy();

      // Toggle Codex off, then immediately back on without any intermediate progress event.
      act(() => {
        rerenderWithRuntimes(claudeOnly);
      });
      await flushQueryResult();
      act(() => {
        rerenderWithRuntimes(bothEnabled);
      });
      await flushQueryResult();

      // Prior progress from before the toggle must stay discarded.
      expect(screen.queryByText("of 20")).toBeNull();
      expect(screen.queryByRole("progressbar", { name: "Claude Code history read" })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("refreshes runtime settings on Refresh and clears a runtime disabled by another process", async () => {
    const initialRuntimes = enabledOnlyRuntimes("claude", "codex");
    const nextRuntimes = enabledOnlyRuntimes("claude");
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
    // One fake clock for the whole flow: each step settles in a fixed number of flushes, and no
    // step waits on real timers or loses a pending fake timer to a clock switch.
    jest.useFakeTimers();
    try {
      renderPageWithAppRuntime({ workspaceGetSettingsSnapshot, usageReportRead });

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);

      // Select Codex while it is still enabled.
      fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
      fireEvent.click(screen.getByRole("option", { name: /Codex/ }));
      await flushQueryResult();
      expect(screen.getByText("2 sessions · $12.50")).toBeTruthy();
      expect(usageReportRead.mock.calls.map((call) => call[0].runtime)).toEqual([null, "codex"]);

      // Another process disables Codex in shared settings without invalidating this client's cache.
      snapshot = createSettingsSnapshotFixture({ agentRuntimes: nextRuntimes });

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
      runnerId: TEST_RUNNER_ID,
      range: { kind: "last_7_days" },
      runtime: null,
    });
  });

  test("refreshes runtime settings on Retry after a disabled-runtime read error", async () => {
    const initialRuntimes = enabledOnlyRuntimes("claude", "codex");
    const nextRuntimes = enabledOnlyRuntimes("claude");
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
    // One fake clock for the whole flow: each step settles in a fixed number of flushes, and no
    // step waits on real timers or loses a pending fake timer to a clock switch.
    jest.useFakeTimers();
    try {
      renderPageWithAppRuntime({ workspaceGetSettingsSnapshot, usageReportRead });

      await flushQueryResult();
      await flushQueryResult();
      advanceClock(SKELETON_MIN_MS);

      fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
      fireEvent.click(screen.getByRole("option", { name: /Codex/ }));
      await flushQueryResult();
      expect(screen.getByText("2 sessions · $12.50")).toBeTruthy();

      // Another process disables Codex; switching range fails against the host.
      codexDisabled = true;
      fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
      await flushQueryResult();
      expect(screen.getByText("Codex is disabled or not configured.")).toBeTruthy();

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
    const initialRuntimes = enabledOnlyRuntimes("claude", "codex");
    const nextRuntimes = enabledOnlyRuntimes("claude");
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
    jest.useFakeTimers();
    try {
      renderPageWithAppRuntime({
        workspaceGetSettingsSnapshot: mock(async () => snapshot),
        usageReportRead,
      });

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
        runnerId: TEST_RUNNER_ID,
        range: { kind: "last_7_days" },
        runtime: null,
      });
    } finally {
      onlineManager.setOnline(true);
      jest.useRealTimers();
    }
  });

  test("clears a stale refresh settings error when the user changes date range", async () => {
    const enabledRuntimes = enabledOnlyRuntimes("claude");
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
    jest.useFakeTimers();
    try {
      renderPageWithAppRuntime({ workspaceGetSettingsSnapshot, usageReportRead });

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
    const enabledRuntimes = enabledOnlyRuntimes("claude");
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
    jest.useFakeTimers();
    try {
      renderPageWithAppRuntime({ workspaceGetSettingsSnapshot, usageReportRead });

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
        { runnerId: TEST_RUNNER_ID, range: { kind: "last_30_days" }, runtime: null },
        { runnerId: TEST_RUNNER_ID, range: { kind: "last_7_days" }, runtime: null },
      ]);
    } finally {
      jest.useRealTimers();
    }
  });
});
