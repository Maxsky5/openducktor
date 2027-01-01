import {
  type RunnerSummary,
  splitUsageId,
  type UsageFigure,
  type UsagePeriod,
  type UsageReport,
} from "@openducktor/contracts";
import { ChevronDown } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { Button } from "@/components/ui/button";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { cn } from "@/lib/utils";
import {
  endsToday,
  type FigureGap,
  formatCount,
  formatCountOf,
  formatShare,
  formatTableMetric,
  METRIC_TEXT,
  PERIOD_TEXT,
  partialTotalText,
  type PeriodTotal,
  periodSeriesTotal,
  providerName,
  periodName,
  shareOf,
  shownValue,
  USAGE_RUNTIME_LABELS,
  USAGE_RUNTIMES,
  type UsageMetric,
  type UsageSeriesItem,
} from "./usage-format";
import { Explained, IncompleteMark, MetricValue, SectionHeading } from "./usage-parts";
import type { UsageReportState } from "./use-usage-report";

type BreakdownView = "model" | "project" | "runner" | "period";

/** Rows shown before Show all. */
const COLLAPSED_ROWS = 10;

type RankedRow = {
  id: string;
  name: string;
  detail: string | null;
  /** True when only the detail tells the row from a row of the same name. */
  keepsDetail?: boolean;
  figure: UsageFigure;
  icon?: ReactNode;
};

const byValue =
  (metric: UsageMetric) =>
  (left: RankedRow, right: RankedRow): number =>
    (shownValue(right.figure, metric) ?? -1) - (shownValue(left.figure, metric) ?? -1);

const HEAD = "h-9 px-3 align-middle text-xs font-medium text-muted-foreground";
const CELL = "h-12 px-3 tabular-nums";

/** Up to 10 rows, and a button that shows the rest. */
function useCollapsedRows<Row>(rows: readonly Row[]) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? rows : rows.slice(0, COLLAPSED_ROWS);
  const toggle =
    rows.length > COLLAPSED_ROWS ? (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="self-start text-muted-foreground"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? "Show fewer" : `Show all ${formatCount(rows.length)}`}
        <ChevronDown
          className={cn("size-4 transition-transform", expanded && "rotate-180")}
          aria-hidden="true"
        />
      </Button>
    ) : null;
  return { shown, toggle };
}

/** A numeric column keeps one width, so columns stay in place when the metric changes. */
const NUMBER_HEAD = cn(HEAD, "w-20 whitespace-nowrap text-right @xl:w-24");

/** Shows a column of the other metric only in a wide page; a narrow page shows the selected one. */
const metricColumn = (column: UsageMetric, metric: UsageMetric): string =>
  column === metric ? "" : "hidden @xl:table-cell";

/** Models or projects, ranked by the selected metric, with their share of it. */
function RankedTable({
  rows,
  nameHeader,
  totals,
  metric,
}: {
  rows: readonly RankedRow[];
  nameHeader: string;
  totals: UsageFigure;
  metric: UsageMetric;
}): ReactElement {
  const ranked = rows.toSorted(byValue(metric));
  const { shown, toggle } = useCollapsedRows(ranked);
  const total = shownValue(totals, metric);
  const top = ranked[0] ? (shownValue(ranked[0].figure, metric) ?? 0) : 0;
  return (
    <>
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-border text-left">
            <th scope="col" className={cn(HEAD, "hidden w-10 @md:table-cell")}>
              #
            </th>
            <th scope="col" className={HEAD}>
              {nameHeader}
            </th>
            <th scope="col" className={cn(NUMBER_HEAD, "hidden @2xl:table-cell")}>
              Sessions
            </th>
            <th scope="col" className={cn(NUMBER_HEAD, "hidden @xl:table-cell")}>
              % of {METRIC_TEXT[metric].noun}
            </th>
            <th scope="col" className={cn(NUMBER_HEAD, metricColumn("cost", metric))}>
              {METRIC_TEXT.cost.label}
            </th>
            <th scope="col" className={cn(NUMBER_HEAD, metricColumn("tokens", metric))}>
              {METRIC_TEXT.tokens.label}
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row, index) => {
            const value = shownValue(row.figure, metric);
            const share = shareOf(row.figure, total, metric);
            const barShare = top > 0 && value ? value / top : 0;
            const shareText = share === null ? "—" : formatShare(share);
            return (
              <tr key={row.id} className="border-b border-border/60 hover:bg-muted/40">
                <td className={cn(CELL, "hidden text-muted-foreground @md:table-cell")}>
                  {index + 1}
                </td>
                <td className={cn(CELL, "relative min-w-0")}>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span
                      className={cn(
                        "flex min-w-0 gap-2",
                        row.icon ? "items-center" : "items-baseline",
                      )}
                    >
                      {row.icon}
                      <span className="truncate font-medium">{row.name}</span>
                      {row.detail ? (
                        // A narrow page keeps the width for the name.
                        <span
                          className={cn(
                            "truncate text-xs text-muted-foreground",
                            !row.keepsDetail && "hidden @3xl:inline",
                          )}
                        >
                          {row.detail}
                        </span>
                      ) : null}
                      <IncompleteMark figure={row.figure} />
                    </span>
                    {/* A narrower page shows the columns that it hides under the name. */}
                    <span className="text-xs text-muted-foreground @2xl:hidden">
                      {formatCountOf(row.figure.sessions, "session")}
                      <span className="@xl:hidden"> · {shareText}</span>
                    </span>
                  </div>
                  {/* The bar sits under the name, so the name stays centered in the row. A bar
                      under 1% of the top row would read as a stray dot. */}
                  {barShare >= 0.01 ? (
                    <span
                      className="absolute bottom-1.5 left-3 hidden h-0.5 w-[calc(100%-1.5rem)] max-w-64 @2xl:block"
                      aria-hidden="true"
                    >
                      <span
                        className="block h-full rounded-full bg-foreground/45"
                        style={{ width: `${barShare * 100}%` }}
                      />
                    </span>
                  ) : null}
                </td>
                <td className={cn(CELL, "hidden text-right text-muted-foreground @2xl:table-cell")}>
                  {formatCount(row.figure.sessions)}
                </td>
                <td className={cn(CELL, "hidden text-right text-muted-foreground @xl:table-cell")}>
                  {shareText}
                </td>
                <td
                  className={cn(
                    CELL,
                    "text-right",
                    metricColumn("cost", metric),
                    metric === "cost" && "font-medium",
                  )}
                >
                  <MetricValue figure={row.figure} metric="cost" exact />
                </td>
                <td
                  className={cn(
                    CELL,
                    "text-right",
                    metricColumn("tokens", metric),
                    metric === "tokens" && "font-medium",
                  )}
                >
                  <MetricValue figure={row.figure} metric="tokens" exact />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {toggle}
    </>
  );
}

/** The known total of a period. A partial total has a mark that explains what it leaves out. */
function SumCell({
  total,
  metric,
  className,
}: {
  total: PeriodTotal;
  metric: UsageMetric;
  className?: string;
}): ReactElement {
  return (
    <td className={cn(CELL, "relative text-right", className)}>
      {total.partial ? (
        <Explained text={partialTotalText(total.gaps)}>
          {formatTableMetric(total.value, metric)}
          {/* The mark sits in the cell padding, so the digits of the column line up. */}
          <span className="absolute right-1 text-muted-foreground">*</span>
        </Explained>
      ) : (
        formatTableMetric(total.value, metric)
      )}
    </td>
  );
}

/** One period row: its name, each series's value, the total, and the total of the other metric. */
function PeriodRow({
  period,
  label,
  series,
  metric,
}: {
  period: UsagePeriod;
  label: ReactNode;
  series: readonly UsageSeriesItem[];
  metric: UsageMetric;
}): ReactElement {
  const total = periodSeriesTotal(period, series, metric);
  return (
    <tr className="border-b border-border/60 hover:bg-muted/40">
      <td className={cn(CELL, "whitespace-nowrap")}>{label}</td>
      {total.parts.map(({ id, figure }) => (
        <td
          key={id}
          className={cn(CELL, "hidden text-right text-muted-foreground @2xl:table-cell")}
        >
          {figure ? (
            <MetricValue figure={figure} metric={metric} exact />
          ) : (
            formatTableMetric(0, metric)
          )}
        </td>
      ))}
      <SumCell total={total} metric={metric} className="font-medium" />
      <SumCell
        total={periodSeriesTotal(period, series, otherMetric(metric))}
        metric={otherMetric(metric)}
        className="text-muted-foreground"
      />
    </tr>
  );
}

const otherMetric = (metric: UsageMetric): UsageMetric => (metric === "tokens" ? "cost" : "tokens");

/** What the partial totals of the shown periods leave out, over both metric columns. */
const partialGapsOf = (
  periods: readonly UsagePeriod[],
  series: readonly UsageSeriesItem[],
  metric: UsageMetric,
): Set<FigureGap> => {
  const gaps = new Set<FigureGap>();
  for (const period of periods)
    for (const column of [metric, otherMetric(metric)]) {
      const total = periodSeriesTotal(period, series, column);
      if (total.partial) for (const gap of total.gaps) gaps.add(gap);
    }
  return gaps;
};

/** One row per period, newest first, with each runtime or source's value. */
function PeriodTable({
  report,
  series,
  metric,
}: {
  report: UsageReport;
  series: readonly UsageSeriesItem[];
  metric: UsageMetric;
}): ReactElement {
  const lastStart = report.periods.at(-1)?.start;
  const inProgress = endsToday(report);
  const periods = report.periods.toReversed();
  const { shown, toggle } = useCollapsedRows(periods);
  const periodLabel = PERIOD_TEXT[report.granularity].label;
  const gaps = partialGapsOf(shown, series, metric);
  return (
    <>
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-border text-left">
            <th scope="col" className={HEAD}>
              {periodLabel}
            </th>
            {series.map((item) => (
              <th
                key={item.id}
                scope="col"
                className={cn(NUMBER_HEAD, "hidden @2xl:table-cell @2xl:w-36")}
              >
                <span
                  className="inline-flex max-w-full items-center gap-1.5 align-middle leading-none"
                  title={item.label}
                >
                  <AgentRuntimeIcon runtimeKind={item.runtime} className="size-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
              </th>
            ))}
            <th scope="col" className={NUMBER_HEAD}>
              Total
            </th>
            <th scope="col" className={NUMBER_HEAD}>
              {METRIC_TEXT[otherMetric(metric)].label}
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((period) => (
            <PeriodRow
              key={period.start}
              period={period}
              label={
                <>
                  {periodName(period, report.granularity)}
                  {inProgress && period.start === lastStart ? (
                    <span className="ml-1.5 text-xs text-muted-foreground">so far</span>
                  ) : null}
                </>
              }
              series={series}
              metric={metric}
            />
          ))}
        </tbody>
      </table>
      {toggle}
      {gaps.size > 0 ? (
        <p className="px-3 pt-2 text-xs text-muted-foreground">* {partialTotalText(gaps)}</p>
      ) : null}
    </>
  );
}

const modelRows = (report: UsageReport): RankedRow[] =>
  report.byModel.map((row) => ({
    id: row.id,
    name: row.model ?? "Unknown model",
    detail: row.provider === null ? null : providerName(row.provider),
    figure: row.figure,
  }));

/** Equal folders of two runners stay two projects, so a folder names its runner. */
const projectRows = (
  report: UsageReport,
  runners: readonly RunnerSummary[],
  showRunners: boolean,
): RankedRow[] =>
  report.byProject.map((row) => {
    const runner = runners.find((entry) => entry.runnerId === splitUsageId(row.id).runnerId);
    return {
      id: row.id,
      name: row.label,
      detail: showRunners ? (runner?.displayName ?? null) : null,
      keepsDetail: true,
      figure: row.figure,
    };
  });

/** The runners of a report, each with the runtimes that it used. */
const runnerRows = (
  report: UsageReport,
  byRunner: UsageReportState["byRunner"],
  runners: readonly RunnerSummary[],
): RankedRow[] => {
  const active = new Set(
    (report.bySource ?? []).filter((row) => row.figure.sessions > 0).map((row) => row.source),
  );
  return byRunner.map(({ runnerId, figure }) => {
    const runner = runners.find((row) => row.runnerId === runnerId);
    const used = USAGE_RUNTIMES.filter((runtime) =>
      report.sources?.some(
        ({ id, runtimeKind }) =>
          runtimeKind === runtime && splitUsageId(id).runnerId === runnerId && active.has(id),
      ),
    );
    return {
      id: runnerId,
      name: runner?.displayName ?? runnerId,
      detail: used.map((runtime) => USAGE_RUNTIME_LABELS[runtime]).join(", ") || null,
      figure,
      icon: <RunnerIcon status={runner?.status} className="size-4 text-muted-foreground" />,
    };
  });
};

/** Models, projects, runners, or periods of the report in one table. */
export function UsageBreakdown({
  report,
  series,
  byRunner,
  runners,
  pending,
  metric,
}: {
  report: UsageReport;
  series: readonly UsageSeriesItem[];
  byRunner: UsageReportState["byRunner"];
  runners: readonly RunnerSummary[];
  /** The runners that still read. */
  pending: UsageReportState["pending"];
  metric: UsageMetric;
}): ReactElement {
  const [selectedView, setView] = useState<BreakdownView>("model");
  const showRunners = byRunner.length + pending.length > 1;
  // A report of one runner has no runners to compare.
  const view = selectedView === "runner" && !showRunners ? "model" : selectedView;
  let table: ReactNode;
  if (view === "model")
    table = (
      <RankedTable
        rows={modelRows(report)}
        nameHeader="Model"
        totals={report.totals}
        metric={metric}
      />
    );
  else if (view === "project")
    table = (
      <RankedTable
        rows={projectRows(report, runners, showRunners)}
        nameHeader="Project"
        totals={report.totals}
        metric={metric}
      />
    );
  else if (view === "runner")
    table = (
      <RankedTable
        rows={runnerRows(report, byRunner, runners)}
        nameHeader="Runner"
        totals={report.totals}
        metric={metric}
      />
    );
  else table = <PeriodTable report={report} series={series} metric={metric} />;
  return (
    <section aria-labelledby="usage-breakdown" className="flex flex-col gap-2">
      <SectionHeading
        id="usage-breakdown"
        title="Breakdown"
        action={
          <ToggleTabs
            aria-label="Breakdown by"
            value={view}
            onValueChange={setView}
            // A narrow page gives the views a full-width row, as the ranges have.
            className={cn(
              "grid w-full @lg:inline-flex @lg:w-fit",
              showRunners ? "grid-cols-4" : "grid-cols-3",
            )}
          >
            <ToggleTabsItem value="model">Model</ToggleTabsItem>
            <ToggleTabsItem value="project">Project</ToggleTabsItem>
            {showRunners ? <ToggleTabsItem value="runner">Runner</ToggleTabsItem> : null}
            <ToggleTabsItem value="period">{PERIOD_TEXT[report.granularity].label}</ToggleTabsItem>
          </ToggleTabs>
        }
      />
      {/* A narrow window scrolls the table sideways instead of squeezing its columns. */}
      <div className="flex flex-col overflow-x-auto">{table}</div>
    </section>
  );
}
