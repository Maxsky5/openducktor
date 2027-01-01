import { describe, expect, test } from "bun:test";
import type { UsageFigure, UsagePeriod, UsageReport, UsageSource } from "@openducktor/contracts";
import {
  figureGaps,
  formatUsageSourceLabel,
  labelDates,
  missingReason,
  partialTotalText,
  periodSeriesTotal,
  periodTotal,
  reportSeries,
  shareOf,
} from "./usage-format";

const figure = (overrides: Partial<UsageFigure> = {}): UsageFigure => ({
  tokens: { input: 100, cacheRead: 800, cacheWrite: 50, output: 50, processed: 1_000 },
  unmeasured: 0,
  sessions: 2,
  complete: true,
  cost: { usd: 4, state: "complete", unpricedTokens: 0 },
  ...overrides,
});

const NO_TOKENS = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, processed: 0 };

/** A zero that unread history cannot confirm. */
const unconfirmedZero = (): UsageFigure =>
  figure({
    tokens: NO_TOKENS,
    sessions: 0,
    complete: false,
    cost: { usd: 0, state: "none", unpricedTokens: 0 },
  });

const period = (runtimes: UsagePeriod["runtimes"]): UsagePeriod => ({
  start: "2026-11-20",
  end: "2026-11-20",
  runtimes,
});

describe("figureGaps", () => {
  test("names what a value leaves out in each metric", () => {
    const gappy = figure({
      unmeasured: 3,
      complete: false,
      cost: { usd: 4, state: "partial", unpricedTokens: 200 },
    });
    expect(figureGaps(gappy, "tokens")).toEqual(["uncounted", "unread"]);
    expect(figureGaps(gappy, "cost")).toEqual(["unpriced", "unread"]);
    expect(figureGaps(figure(), "cost")).toEqual([]);
  });

  test("gives the reason of a missing value", () => {
    const noCounts = figure({
      tokens: NO_TOKENS,
      unmeasured: 1,
      cost: { usd: 0, state: "unavailable", unpricedTokens: 0 },
    });
    expect(missingReason(noCounts, "tokens")).toBe("These requests have no token counts.");
    expect(missingReason(noCounts, "cost")).toBe("These requests have no token counts.");
    expect(
      missingReason(
        figure({ cost: { usd: 0, state: "unavailable", unpricedTokens: 1_000 } }),
        "cost",
      ),
    ).toBe("The rate catalog lists no rate for this usage.");
    expect(missingReason(unconfirmedZero(), "tokens")).toBe(
      "Some history could not be read, so a zero is not confirmed.",
    );
    expect(missingReason(figure({ complete: false }), "tokens")).toBeNull();
  });
});

describe("shareOf", () => {
  test("gives no share to an unconfirmed zero or a missing total", () => {
    expect(shareOf(figure(), 4_000, "tokens")).toBe(0.25);
    expect(shareOf(unconfirmedZero(), 4_000, "tokens")).toBeNull();
    expect(shareOf(figure(), null, "tokens")).toBeNull();
    expect(shareOf(figure(), 0, "tokens")).toBeNull();
  });
});

describe("periodTotal", () => {
  test("sums the shown values and keeps the runtime order", () => {
    const total = periodTotal(
      period([
        { runtime: "codex", figure: figure() },
        {
          runtime: "claude",
          figure: figure({ cost: { usd: 1, state: "complete", unpricedTokens: 0 } }),
        },
      ]),
      ["claude", "codex", "opencode"],
      "cost",
    );
    expect(total.value).toBe(5);
    expect(total.partial).toBe(false);
    expect(total.parts.map((part) => [part.runtime, part.value])).toEqual([
      ["claude", 1],
      ["codex", 4],
      ["opencode", 0],
    ]);
  });

  test("is partial when a value is missing", () => {
    const total = periodTotal(
      period([
        { runtime: "claude", figure: figure() },
        {
          runtime: "codex",
          figure: figure({ cost: { usd: 0, state: "unavailable", unpricedTokens: 1_000 } }),
        },
      ]),
      ["claude", "codex"],
      "cost",
    );
    expect(total).toMatchObject({ value: 4, partial: true, gaps: ["unpriced"] });
    expect(partialTotalText(total.gaps)).toBe("Total of the known values. Some usage has no rate.");
  });

  test("is partial when a figure has unread history", () => {
    const total = periodTotal(
      period([{ runtime: "claude", figure: figure({ complete: false }) }]),
      ["claude"],
      "tokens",
    );
    expect(total).toMatchObject({ value: 1_000, partial: true, gaps: ["unread"] });
  });

  test("names a gap that leaves the total whole, without the partial mark", () => {
    const total = periodTotal(
      period([
        {
          runtime: "claude",
          figure: figure({ cost: { usd: 4, state: "partial", unpricedTokens: 200 } }),
        },
      ]),
      ["claude"],
      "cost",
    );
    expect(total).toMatchObject({ value: 4, partial: false, gaps: ["unpriced"] });
  });
});

const days = (start: string, count: number): UsagePeriod[] =>
  Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.parse(`${start}T00:00:00Z`) + index * 86_400_000)
      .toISOString()
      .slice(0, 10);
    return { start: date, end: date, runtimes: [] };
  });

const labels = (periods: UsagePeriod[], count: number) =>
  labelDates(periods, count, "day").map((date) => date.toISOString().slice(0, 10));

describe("labelDates", () => {
  test("steps back from the last day in whole weeks and keeps the first day", () => {
    expect(labels(days("2026-10-24", 30), 5)).toEqual([
      "2026-10-24",
      "2026-11-01",
      "2026-11-08",
      "2026-11-15",
      "2026-11-22",
    ]);
  });

  test("gives a narrow plot the first, a middle, and the last day", () => {
    expect(labels(days("2026-10-24", 30), 3)).toEqual(["2026-10-24", "2026-11-08", "2026-11-22"]);
  });

  test("labels every day of a short range", () => {
    expect(labels(days("2026-11-16", 7), 7)).toHaveLength(7);
  });
});

describe("usage sources", () => {
  const sources: UsageSource[] = [
    {
      id: "runner-a:claude-1",
      runtimeKind: "claude",
      runtimeProfileNames: ["Claude Code"],
    },
    {
      id: "runner-a:claude-2",
      runtimeKind: "claude",
      runtimeProfileNames: ["Work"],
    },
    {
      id: "runner-a:codex",
      runtimeKind: "codex",
      runtimeProfileNames: ["Codex"],
    },
  ];

  test("omits profile names when a harness has one source or matches its default label", () => {
    expect(formatUsageSourceLabel(sources[2]!, sources)).toBe("Codex");
    expect(formatUsageSourceLabel(sources[0]!, sources)).toBe("Claude Code");
    expect(
      formatUsageSourceLabel({ ...sources[0]!, runtimeProfileNames: ["Claude"] }, sources),
    ).toBe("Claude Code");
    expect(formatUsageSourceLabel(sources[1]!, sources)).toBe("Claude Code · Work");
  });

  test("splits the series of one runner by source and sums source figures per period", () => {
    const report: UsageReport = {
      range: { start: "2026-11-20", end: "2026-11-20" },
      granularity: "day",
      timeZone: "UTC",
      resultAt: "2026-11-20T12:00:00Z",
      pricing: { source: "models.dev", updatedAt: null, issue: null },
      totals: figure(),
      byRuntime: [
        { runtime: "claude", figure: figure() },
        { runtime: "codex", figure: figure() },
      ],
      sources,
      bySource: [
        { source: "runner-a:claude-1", figure: figure() },
        { source: "runner-a:claude-2", figure: figure() },
        { source: "runner-a:codex", figure: figure() },
      ],
      byModel: [],
      byProject: [],
      periods: [],
      coverage: [],
    };

    const series = reportSeries(report);
    expect(series.map((item) => [item.id, item.label, item.isSource])).toEqual([
      ["runner-a:claude-1", "Claude Code", true],
      ["runner-a:claude-2", "Claude Code · Work", true],
      ["runner-a:codex", "Codex", true],
    ]);

    // Across runners, a runtime is one series.
    const elsewhere = sources.map((source) => ({
      ...source,
      id: source.id.replace("runner-a", "runner-b"),
    }));
    expect(
      reportSeries({ ...report, sources: [...sources, ...elsewhere] }).map((item) => item.label),
    ).toEqual(["Claude Code", "Codex"]);

    const periodWithSources: UsagePeriod = {
      start: "2026-11-20",
      end: "2026-11-20",
      runtimes: [{ runtime: "claude", figure: figure() }],
      sources: [
        {
          source: "runner-a:claude-1",
          figure: figure({ cost: { usd: 2, state: "complete", unpricedTokens: 0 } }),
        },
        {
          source: "runner-a:claude-2",
          figure: figure({ cost: { usd: 5, state: "complete", unpricedTokens: 0 } }),
        },
      ],
    };

    const total = periodSeriesTotal(periodWithSources, series, "cost");
    expect(total.value).toBe(7);
    expect(total.parts.map((part) => [part.id, part.value])).toEqual([
      ["runner-a:claude-1", 2],
      ["runner-a:claude-2", 5],
      ["runner-a:codex", 0],
    ]);
  });
});
