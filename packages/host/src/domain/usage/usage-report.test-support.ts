import { usagePeriods } from "./usage-calendar";
import type { UsageIndexFigures } from "./usage-report";

/** The figures of a daily range without activity, with the given changes. */
export const emptyUsageFigures = (
  changes: Partial<UsageIndexFigures> = {},
  range = { start: "2026-11-02", end: "2026-11-04" },
): UsageIndexFigures => ({
  resultAtMs: Date.parse("2026-11-21T12:00:00Z"),
  range,
  granularity: "day",
  periodBounds: usagePeriods(range.start, range.end, "day"),
  withoutHistory: [],
  issues: [],
  byRuntime: [],
  periods: [],
  byModel: [],
  byProject: [],
  projects: [],
  pricing: {
    source: "models.dev",
    updatedAtMs: Date.parse("2026-11-21T08:00:00Z"),
    failure: null,
  },
  ...changes,
});
