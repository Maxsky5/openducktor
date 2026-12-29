import type {
  AggregateUsageReport,
  RunnerSummary,
  UsageFigure,
  UsageIndexProgress,
  UsageReport,
  UsageSource,
} from "@openducktor/contracts";
import { addUsageSums, EMPTY_USAGE_SUMS, usageFigure } from "./usage-figure";

type Owner = Pick<RunnerSummary, "runnerId" | "displayName">;
type Contribution = { owner: Owner; report: UsageReport };
const qualified = (owner: Owner, id: string) => owner.runnerId + ":" + id;
const labeled = (owner: Owner, label: string) => owner.displayName + " · " + label;
const qualifySource = (owner: Owner, source: UsageSource, label: typeof labeled): UsageSource => ({
  ...source,
  id: qualified(owner, source.id),
  runtimeProfileNames: source.runtimeProfileNames.map((name) => label(owner, name)),
});
export const qualifyUsageProgress = (
  runnerId: string,
  progress: UsageIndexProgress,
): UsageIndexProgress => ({
  ...progress,
  runnerId,
  sources: progress.sources?.map((row) => ({ ...row, source: runnerId + ":" + row.source })),
  availableSources: progress.availableSources?.map((row) => ({
    ...row,
    id: runnerId + ":" + row.id,
  })),
});

const sum = (figures: UsageFigure[], missing: boolean) =>
  usageFigure(
    figures.reduce(
      (total, row) =>
        addUsageSums(total, {
          ...row.tokens,
          unmeasured: row.unmeasured,
          sessions: row.sessions,
          unpricedTokens: row.cost.unpricedTokens,
          costUsd: row.cost.usd,
        }),
      EMPTY_USAGE_SUMS,
    ),
    !missing && figures.every((row) => row.complete),
  );

const combine = <A extends { figure: UsageFigure }>(
  rows: A[],
  key: (item: A) => string,
  missing: boolean,
) =>
  Array.from(Map.groupBy(rows, key).values(), (group) => ({
    ...group[0]!,
    figure: sum(
      group.map((row) => row.figure),
      missing,
    ),
  }));

export const aggregateUsage = (
  entries: Contribution[],
  missing: AggregateUsageReport["missing"],
  /** One registered runner needs no name beside its projects and profiles. */
  showRunner: boolean,
): AggregateUsageReport => {
  const label: typeof labeled = showRunner ? labeled : (_, text) => text;
  const contributors = entries.map(({ owner }) => owner.runnerId);
  const first = entries[0]?.report;
  if (!first) return { report: null, incomplete: true, missing, contributors };
  const gaps = missing.length > 0;
  const reports = entries.map((entry) => entry.report);
  const totals = sum(
    reports.map((row) => row.totals),
    gaps,
  );
  const coverage = Array.from(
    Map.groupBy(
      reports.flatMap((row) => row.coverage),
      (row) => row.runtime,
    ),
    ([runtime, group]): UsageReport["coverage"][number] => ({
      runtime,
      state:
        gaps || group.some((row) => row.state === "partial")
          ? "partial"
          : group.every((row) => row.state === "no_history")
            ? "no_history"
            : "complete",
      issues: group.flatMap((row) => row.issues),
    }),
  );
  const issues = entries.flatMap(({ owner, report }) =>
    report.pricing.issue ? [label(owner, report.pricing.issue)] : [],
  );
  // A runner without a selected source prices nothing, so it has no rates to name.
  const dates = reports
    .filter((report) => report.coverage.length > 0)
    .map((report) => report.pricing.updatedAt);
  return {
    missing,
    contributors,
    incomplete: !totals.complete,
    report: {
      timeZone: first.timeZone,
      range: first.range,
      granularity: first.granularity,
      resultAt: reports.map((report) => report.resultAt).sort()[0]!,
      pricing: {
        source: [...new Set(reports.map((report) => report.pricing.source))].join(", "),
        updatedAt: dates.includes(null) ? null : (dates.sort()[0] ?? null),
        issue: issues.length ? issues.join(" ") : null,
      },
      totals,
      coverage,
      periods: first.periods.map(({ start, end }, index) => ({
        start,
        end,
        runtimes: combine(
          reports.flatMap((report) => report.periods[index]!.runtimes),
          (row) => row.runtime,
          gaps,
        ),
        sources: entries.flatMap(({ owner, report }) =>
          (report.periods[index]!.sources ?? []).map((row) => ({
            ...row,
            source: qualified(owner, row.source),
          })),
        ),
      })),
      byRuntime: combine(
        reports.flatMap((report) => report.byRuntime),
        (row) => row.runtime,
        gaps,
      ),
      byModel: combine(
        reports.flatMap((report) => report.byModel),
        (row) => row.id,
        gaps,
      ).sort((a, b) => b.figure.tokens.processed - a.figure.tokens.processed),
      byProject: entries.flatMap(({ owner, report }) =>
        report.byProject.map((row) => ({
          ...row,
          id: qualified(owner, row.id),
          label: label(owner, row.label),
        })),
      ),
      sources: entries.flatMap(({ owner, report }) =>
        (report.sources ?? []).map((source) => qualifySource(owner, source, label)),
      ),
      bySource: entries.flatMap(({ owner, report }) =>
        (report.bySource ?? []).map((row) => ({ ...row, source: qualified(owner, row.source) })),
      ),
      sourceCoverage: entries.flatMap(({ owner, report }) =>
        (report.sourceCoverage ?? []).map((row) => ({
          ...row,
          source: qualified(owner, row.source),
        })),
      ),
    },
  };
};
