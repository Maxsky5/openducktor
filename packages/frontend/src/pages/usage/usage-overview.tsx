import type { UsageFigure, UsageReport } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Skeleton } from "@/components/ui/skeleton";
import {
  endsToday,
  formatCompactCount,
  formatCountOf,
  formatShare,
  formatUsd,
  leftOutNote,
  METRIC_TEXT,
  metricValue,
  PERIOD_TEXT,
  shareOf,
  shownValue,
  type UsageMetric,
  type UsageSeriesItem,
} from "./usage-format";
import { IncompleteMark, MetricValue, RuntimeDot } from "./usage-parts";
import { UsageTrendChart } from "./usage-trend-chart";

/** The other metric of a figure, as a short detail: `$1,204` or `59.8B tokens`. */
const otherMetricText = (figure: UsageFigure, metric: UsageMetric): string | null => {
  if (metric === "cost") {
    const tokens = metricValue(figure, "tokens");
    return tokens === null ? null : `${formatCompactCount(tokens)} tokens`;
  }
  const cost = metricValue(figure, "cost");
  return cost === null || figure.cost.state === "none" ? null : formatUsd(cost);
};

type RuntimeRowProps = {
  item: UsageSeriesItem;
  /** Undefined while the only runners that have the runtime still read. */
  figure: UsageFigure | undefined;
  totals: UsageFigure;
  metric: UsageMetric;
};

function RuntimeRow({ item, figure, totals, metric }: RuntimeRowProps): ReactElement {
  return (
    <li className="flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2">
        <RuntimeDot color={item.color} />
        <AgentRuntimeIcon runtimeKind={item.runtime} className="size-4 shrink-0" />
        <span className="truncate text-sm font-medium">{item.label}</span>
        {figure ? (
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-sm font-semibold tabular-nums">
            <IncompleteMark figure={figure} />
            <MetricValue figure={figure} metric={metric} />
          </span>
        ) : (
          <Skeleton className="ml-auto h-4 w-12" />
        )}
      </div>
      {figure ? (
        <RuntimeDetail figure={figure} totals={totals} metric={metric} />
      ) : (
        <Skeleton className="ml-4 h-4 w-40" />
      )}
    </li>
  );
}

/**
 * The sessions, the share, and the other metric of a runtime. Each part keeps one line. A separator
 * ends the part before it, so a wrapped line never starts with one.
 */
function RuntimeDetail({
  figure,
  totals,
  metric,
}: Pick<RuntimeRowProps, "totals" | "metric"> & { figure: UsageFigure }): ReactElement {
  const shareValue = shareOf(figure, shownValue(totals, metric), metric);
  const share = shareValue === null ? null : formatShare(shareValue);
  const other = otherMetricText(figure, metric);
  return (
    <span className="flex flex-wrap gap-x-1 pl-4 text-xs text-muted-foreground">
      <span className="whitespace-nowrap">
        {formatCountOf(figure.sessions, "session")}
        {share || other ? " ·" : null}
      </span>
      {share ? (
        <span className="whitespace-nowrap">
          {share}
          {/* Only the wide single column has room for the noun. */}
          <span className="hidden @4xl:inline"> of {METRIC_TEXT[metric].noun}</span>
          {other ? " ·" : null}
        </span>
      ) : null}
      {other ? <span className="whitespace-nowrap">{other}</span> : null}
    </span>
  );
}

/** The total of the range, each runtime or source's part of it, and the trend. */
export function UsageOverview({
  report,
  series,
  metric,
}: {
  report: UsageReport;
  series: readonly UsageSeriesItem[];
  metric: UsageMetric;
}): ReactElement {
  const { totals } = report;
  const summary = [formatCountOf(totals.sessions, "session"), otherMetricText(totals, metric)];
  const note = leftOutNote(totals, metric);
  const runtimeFigures = new Map(report.byRuntime.map((row) => [row.runtime, row.figure]));
  const sourceFigures = new Map((report.bySource ?? []).map((row) => [row.source, row.figure]));
  const chartTitle = `${PERIOD_TEXT[report.granularity].adjective} ${METRIC_TEXT[metric].trend}`;
  return (
    <section
      aria-label="Overview"
      className="grid grid-cols-1 gap-x-12 gap-y-8 @4xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">
            {METRIC_TEXT[metric].headline}
          </span>
          <div className="flex items-center gap-2">
            <span className="text-5xl font-semibold tracking-tight tabular-nums">
              <MetricValue figure={totals} metric={metric} />
            </span>
            <IncompleteMark figure={totals} />
          </div>
          <span className="text-sm text-muted-foreground">
            {summary.filter((part) => part !== null).join(" · ")}
          </span>
          {/* The line keeps its place, so the runtimes stay put when the metric or the report changes. */}
          <span className="min-h-4 text-xs text-muted-foreground">{note}</span>
        </div>
        {/* Above the chart, the runtimes take one column each, near their values. */}
        <ul
          aria-label="By runtime"
          className="grid grid-cols-1 gap-x-8 gap-y-4 @3xl:grid-cols-3 @4xl:grid-cols-1"
        >
          {series.map((item) => {
            const figure = item.isSource
              ? sourceFigures.get(item.id)
              : runtimeFigures.get(item.runtime);
            return (
              <RuntimeRow
                key={item.id}
                item={item}
                figure={figure}
                totals={totals}
                metric={metric}
              />
            );
          })}
        </ul>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">{chartTitle}</h2>
          {series.length > 1 ? (
            // The runtime list is the legend of the bands; the total line needs its own.
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="h-0.5 w-3 rounded-full bg-foreground" aria-hidden="true" />
              Total
            </span>
          ) : null}
        </div>
        <UsageTrendChart
          periods={report.periods}
          granularity={report.granularity}
          series={series}
          metric={metric}
          inProgress={endsToday(report)}
        />
      </div>
    </section>
  );
}
