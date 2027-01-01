import {
  type AggregateUsageReport,
  type RunnerSummary,
  type UsageFigure,
  type UsageIndexProgress,
  type UsageReport,
  joinUsageId,
} from "@openducktor/contracts";
import { addUsageSums, EMPTY_USAGE_SUMS, usageFigure } from "./usage-figure";
import { byProcessed } from "./usage-report";

type Owner = Pick<RunnerSummary, "runnerId" | "displayName">;
type Contribution = { owner: Owner; report: UsageReport };
export const qualifyUsageProgress = (
  runnerId: string,
  progress: UsageIndexProgress,
): UsageIndexProgress => ({
  ...progress,
  runnerId,
  sources: progress.sources?.map((row) => ({ ...row, source: joinUsageId(runnerId, row.source) })),
  availableSources: progress.availableSources?.map((row) => ({
    ...row,
    id: joinUsageId(runnerId, row.id),
  })),
});

/**
 * A figure is complete when each contributor read all of its own history. A missing runner marks
 * the whole report with `incomplete` instead: it says nothing about the history that was read.
 */
const sum = (figures: UsageFigure[]) =>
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
    figures.every((row) => row.complete),
  );

const combine = <A extends { figure: UsageFigure }>(rows: A[], key: (item: A) => string) =>
  Array.from(Map.groupBy(rows, key).values(), (group) => ({
    ...group[0]!,
    figure: sum(group.map((row) => row.figure)),
  }));

export const aggregateUsage = (
  entries: Contribution[],
  missing: AggregateUsageReport["missing"],
  {
    pending,
    sharedProjectIds,
  }: {
    /** The runners that still read. */
    pending: NonNullable<AggregateUsageReport["pending"]>;
    /** The IDs of the projects that are the same on every runner, such as a workspace. */
    sharedProjectIds: ReadonlySet<string>;
  },
): AggregateUsageReport => {
  const contributors = entries.map(({ owner }) => owner.runnerId);
  const first = entries[0]?.report;
  if (!first)
    return {
      report: null,
      incomplete: true,
      missing,
      contributors,
      ...(pending.length > 0 && { pending }),
    };
  const reports = entries.map((entry) => entry.report);
  const totals = sum(reports.map((row) => row.totals));
  const coverage = Array.from(
    Map.groupBy(
      reports.flatMap((row) => row.coverage),
      (row) => row.runtime,
    ),
    ([runtime, group]): UsageReport["coverage"][number] => ({
      runtime,
      state: group.some((row) => row.state === "partial")
        ? "partial"
        : group.every((row) => row.state === "no_history")
          ? "no_history"
          : "complete",
      issues: group.flatMap((row) => row.issues),
    }),
  );
  const projects = entries.flatMap(({ owner, report }) =>
    report.byProject.map((row) =>
      sharedProjectIds.has(row.id) ? row : { ...row, id: joinUsageId(owner.runnerId, row.id) },
    ),
  );
  const severalRunners = entries.length + missing.length + pending.length > 1;
  const issues = entries.flatMap(({ owner, report: { pricing } }) => {
    if (!pricing.issue) return [];
    return [severalRunners ? `${owner.displayName} · ${pricing.issue}` : pricing.issue];
  });
  // A runner without a selected source prices nothing, so it has no rates to name.
  const dates = reports
    .filter((report) => report.coverage.length > 0)
    .map((report) => report.pricing.updatedAt);
  return {
    missing,
    contributors,
    incomplete: missing.length > 0 || pending.length > 0 || !totals.complete,
    ...(pending.length > 0 && { pending }),
    byRunner: entries.map(({ owner, report }) => ({
      runnerId: owner.runnerId,
      figure: report.totals,
    })),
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
        ),
        sources: entries.flatMap(({ owner, report }) =>
          (report.periods[index]!.sources ?? []).map((row) => ({
            ...row,
            source: joinUsageId(owner.runnerId, row.source),
          })),
        ),
      })),
      byRuntime: combine(
        reports.flatMap((report) => report.byRuntime),
        (row) => row.runtime,
      ),
      byModel: combine(
        reports.flatMap((report) => report.byModel),
        (row) => row.id,
      ).sort(byProcessed),
      byProject: combine(projects, (row) => row.id).sort(byProcessed),
      sources: entries.flatMap(({ owner, report }) =>
        (report.sources ?? []).map((source) => ({
          ...source,
          id: joinUsageId(owner.runnerId, source.id),
        })),
      ),
      bySource: entries.flatMap(({ owner, report }) =>
        (report.bySource ?? []).map((row) => ({
          ...row,
          source: joinUsageId(owner.runnerId, row.source),
        })),
      ),
      sourceCoverage: entries.flatMap(({ owner, report }) =>
        (report.sourceCoverage ?? []).map((row) => ({
          ...row,
          source: joinUsageId(owner.runnerId, row.source),
        })),
      ),
    },
  };
};
