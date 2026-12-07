import type { RuntimeKind, UsageGranularity, UsagePeriod } from "@openducktor/contracts";
import { areaY, defineChart, dot, lineY } from "@tanstack/charts";
import { crosshair } from "@tanstack/charts/crosshair";
import { d3Curve } from "@tanstack/charts/d3/shape";
import { whenFocused } from "@tanstack/charts/focus/mark";
import { decorative } from "@tanstack/charts/mark/decorative";
import { Chart, type ChartTooltipBodyRenderContext } from "@tanstack/charts/react/tooltip";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { scaleUtc } from "@tanstack/charts/scales/time";
import { tooltip } from "@tanstack/charts/tooltip";
import { curveLinear, curveMonotoneX } from "d3-shape";
import { type ReactElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  dateOf,
  formatAxisDate,
  formatAxisMetric,
  formatMetric,
  formatShare,
  GAP_TEXT,
  labelDates,
  METRIC_TEXT,
  type PeriodPart,
  PERIOD_TEXT,
  periodName,
  periodSeriesTotal,
  shareOf,
  USAGE_RUNTIME_COLORS,
  USAGE_RUNTIME_LABELS,
  type UsageMetric,
  type UsageSeriesItem,
} from "./usage-format";
import { RuntimeDot } from "./usage-parts";

const CHART_HEIGHT = 280;
const curve = d3Curve(curveMonotoneX);
/** The segment to the period in progress is straight in every mark, as its total is. */
const straight = d3Curve(curveLinear);
/** A fixed axis gutter, so the plot keeps its place when the metric changes. */
const MARGIN = { top: 12, right: 8, bottom: 28, left: 56 };
const NARROW_MARGIN = { ...MARGIN, left: 44 };

/** The number of date labels that fit a plot of a width. */
const labelCountFor = (width: number): number =>
  width < 360 ? 3 : width < 560 ? 4 : width < 800 ? 5 : 7;

/** The width of an element, measured before the first paint and on each resize. */
const useWidth = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(Math.round(element.getBoundingClientRect().width));
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
};

/**
 * One point of one runtime in the stack: its band from `low` to `high`. A runtime without a value
 * in a period, such as usage without a rate, adds nothing there; the tooltip names the gap.
 */
type StackRow = { index: number; date: Date; low: number; high: number };

/** The total of one period. `partial` marks a total that can be higher: see `periodTotal`. */
type TotalRow = { index: number; date: Date; value: number; partial: boolean };

/** The bands of the series, stacked in order, and the total of each period. */
const stackOf = (
  periods: readonly UsagePeriod[],
  series: readonly UsageSeriesItem[],
  metric: UsageMetric,
) => {
  const bands = new Map<string, StackRow[]>(series.map((item) => [item.id, []]));
  const totals: TotalRow[] = periods.map((period, index) => {
    const date = dateOf(period.start);
    const total = periodSeriesTotal(period, series, metric);
    let low = 0;
    for (const part of total.parts) {
      const high = low + (part.value ?? 0);
      bands.get(part.id)?.push({ index, date, low, high });
      low = high;
    }
    return { index, date, value: total.value, partial: total.partial };
  });
  return { bands, totals };
};

/**
 * The rows of a mark before the period in progress with their curve, and the straight segment to
 * that period. Each mark draws through the same periods, so the bands meet the total line.
 */
const segmentsOf = <Row,>(rows: readonly Row[], inProgress: boolean) => {
  const settled = inProgress ? rows.slice(0, -1) : [...rows];
  const current = inProgress ? rows.slice(-2) : [];
  return [
    { rows: settled, curve },
    { rows: current, curve: straight },
  ] as const;
};

/** The share of a series in the total of its period. A series without usage has a zero share. */
const partShare = (part: PeriodPart, total: number, metric: UsageMetric): number | null => {
  if (part.figure) return shareOf(part.figure, total, metric);
  return total > 0 ? 0 : null;
};

/** The values of one period for the tooltip, with their total and what they leave out. */
function TrendTooltip({
  period,
  series,
  granularity,
  metric,
  inProgress,
}: {
  period: UsagePeriod;
  series: readonly UsageSeriesItem[];
  granularity: UsageGranularity;
  metric: UsageMetric;
  inProgress: boolean;
}): ReactElement {
  const total = periodSeriesTotal(period, series, metric);
  return (
    // A custom tooltip body owns its surface.
    <div className="flex min-w-48 flex-col gap-1.5 rounded-lg border border-border bg-popover/95 px-3 py-2.5 backdrop-blur-sm text-xs text-popover-foreground shadow-lg">
      <div className="font-medium">
        {periodName(period, granularity)}
        {inProgress ? <span className="font-normal text-muted-foreground"> · so far</span> : null}
      </div>
      {series.length > 1 ? (
        <div className="flex items-center justify-between gap-2 border-b border-border pb-1.5">
          <span className="flex items-center gap-2 font-medium">
            <span className="h-0.5 w-2.5 rounded-full bg-foreground" aria-hidden="true" />
            Total
          </span>
          <span className="text-sm font-semibold tabular-nums">
            {formatMetric(total.value, metric)}
          </span>
        </div>
      ) : null}
      {total.parts.map((part) => {
        const { id, runtime, label, color, value } = part;
        const share = series.length > 1 ? partShare(part, total.value, metric) : null;
        return (
          <div key={id} className="flex items-center gap-2">
            <RuntimeDot runtime={runtime} color={color} />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
            {share === null ? null : (
              <span className="text-muted-foreground tabular-nums">{formatShare(share)}</span>
            )}
            {/* The tooltip follows the pointer, so a dash cannot explain itself on hover. The
                notes below give its reason. */}
            <span className="min-w-14 text-right font-medium tabular-nums">
              {value === null ? "—" : formatMetric(value, metric)}
            </span>
          </div>
        );
      })}
      {total.gaps.map((gap) => (
        <span key={gap} className="text-[11px] text-muted-foreground">
          {GAP_TEXT[gap].short}
        </span>
      ))}
    </div>
  );
}

/**
 * Usage over time: the runtimes or sources as stacked bands on one zero-based axis, and the total
 * of all of them as a line on top. A period that is still in progress, such as today, ends the
 * total with a dashed segment and an open point.
 */
export function UsageTrendChart({
  periods,
  granularity,
  runtimes,
  series,
  metric,
  inProgress,
}: {
  periods: readonly UsagePeriod[];
  granularity: UsageGranularity;
  runtimes: readonly RuntimeKind[];
  series?: readonly UsageSeriesItem[];
  metric: UsageMetric;
  inProgress: boolean;
}): ReactElement {
  const { ref, width } = useWidth();
  const narrow = width > 0 && width < 480;
  const labelCount = labelCountFor(width);
  const effectiveSeries = useMemo<readonly UsageSeriesItem[]>(
    () =>
      series ??
      runtimes.map((runtime) => ({
        id: runtime,
        runtime,
        label: USAGE_RUNTIME_LABELS[runtime],
        color: USAGE_RUNTIME_COLORS[runtime],
        isSource: false,
      })),
    [runtimes, series],
  );
  const definition = useMemo(() => {
    const last = periods.length - 1;
    const ticks = labelDates(periods, labelCount, granularity);
    const firstTick = ticks[0]?.getTime();
    const lastTick = ticks.at(-1)?.getTime();
    const { bands, totals } = stackOf(periods, effectiveSeries, metric);
    const single = effectiveSeries.length === 1 ? effectiveSeries[0] : undefined;
    // With one series, its band is the total: the line takes its color.
    const totalColor = single ? single.color : "var(--foreground)";
    const [settled, current] = segmentsOf(totals, inProgress);
    const today = inProgress ? totals.slice(-1).filter((row) => row.value > 0) : [];
    const totalLine = { x: "date" as const, y: "value" as const, stroke: totalColor, curve };
    return defineChart({
      margin: narrow ? NARROW_MARGIN : MARGIN,
      marks: [
        ...effectiveSeries.flatMap((item) =>
          segmentsOf(bands.get(item.id) ?? [], inProgress).map((segment) =>
            decorative(
              areaY(segment.rows, {
                x: "date",
                y1: "low",
                y2: "high",
                fill: item.color,
                // The `--chart-area-fill` strength of the theme sets the opacity of the fill.
                curve: segment.curve,
              }),
            ),
          ),
        ),
        // The top of each band, so neighbors stay apart where their colors meet.
        ...(single
          ? []
          : effectiveSeries.flatMap((item) =>
              segmentsOf(bands.get(item.id) ?? [], inProgress).map((segment) =>
                decorative(
                  lineY(segment.rows, {
                    x: "date",
                    y: "high",
                    stroke: item.color,
                    strokeWidth: 1.5,
                    curve: segment.curve,
                  }),
                ),
              ),
            )),
        decorative(lineY(settled.rows, { ...totalLine, strokeWidth: single ? 2 : 1.75 })),
        // Pointer and keyboard focus take every period, also the one in progress, which the
        // solid line stops before. This line only carries the focus; the marks above draw.
        lineY(totals, { id: "usage-total", ...totalLine, strokeOpacity: 0 }),
        // The period in progress is still growing: a faint dashed segment to an open point.
        decorative(
          lineY(current.rows, {
            ...totalLine,
            curve: current.curve,
            strokeWidth: 2,
            strokeDasharray: "4 4",
            strokeOpacity: 0.6,
          }),
        ),
        decorative(
          dot(today, {
            x: "date",
            y: "value",
            r: 3.5,
            fill: "var(--background)",
            stroke: totalColor,
            strokeWidth: 1.75,
          }),
        ),
        // A partial total shows an open point: it can be higher. The point of the period in
        // progress already marks the last period.
        decorative(
          dot(
            totals.filter((row) => row.partial && !(row.index === last && today.length > 0)),
            {
              x: "date",
              y: "value",
              r: 3,
              fill: "var(--background)",
              stroke: totalColor,
              strokeWidth: 1.5,
            },
          ),
        ),
        // The inspected period shows a point on the total.
        whenFocused(
          dot(totals, {
            x: "date",
            y: "value",
            r: 4.5,
            fill: totalColor,
            stroke: "var(--background)",
            strokeWidth: 2,
          }),
          { match: "x" },
        ),
        crosshair({ x: true, y: false }),
      ],
      scales: {
        x: {
          scale: scaleUtc,
          axis: {
            line: false,
            // The first and the last date of the range always show, inside the plot. Full opacity
            // keeps the 11 px labels at 4.5:1.
            tickLabels: {
              fontSize: 11,
              opacity: 1,
              anchor: ({ value }) =>
                value.getTime() === firstTick
                  ? "start"
                  : value.getTime() === lastTick
                    ? "end"
                    : "middle",
            },
            ticks: {
              values: ticks,
              size: 0,
              padding: 10,
              format: (value: Date) => formatAxisDate(value, granularity),
            },
          },
        },
        y: {
          scale: scaleLinear,
          nice: true,
          // A visible but quiet line at each value label, in both themes.
          grid: { stroke: "var(--muted-foreground)", strokeOpacity: 0.22, strokeWidth: 1 },
          axis: {
            line: false,
            // Full opacity, so the 11 px labels reach 4.5:1.
            tickLabels: { fontSize: 11, opacity: 1 },
            ticks: {
              count: 4,
              size: 0,
              padding: 10,
              format: (value: number) => formatAxisMetric(value, metric),
            },
          },
        },
      },
      theme: {
        foreground: "var(--muted-foreground)",
        muted: "var(--muted-foreground)",
        // The point on the total shows the inspected period; a ring would add a second mark.
        focusRing: false,
      },
      focus: "group-x",
      maxFocusDistance: Number.POSITIVE_INFINITY,
      tooltip: {
        use: tooltip,
        // The tooltip sits at the top of the plot, so it never covers the lines it describes.
        anchor: { x: "value", y: "plot-top" },
        placement: ["right", "left"],
        offset: 16,
      },
    });
  }, [periods, effectiveSeries, metric, granularity, inProgress, narrow, labelCount]);

  const renderTooltipBody = ({ points }: ChartTooltipBodyRenderContext<TotalRow>) => {
    const index = points[0]?.datum.index;
    const period = index === undefined ? undefined : periods[index];
    if (!period || index === undefined) return null;
    return (
      <TrendTooltip
        period={period}
        series={effectiveSeries}
        granularity={granularity}
        metric={metric}
        inProgress={inProgress && index === periods.length - 1}
      />
    );
  };

  return (
    <div ref={ref} className="min-w-0">
      <Chart
        definition={definition}
        height={CHART_HEIGHT}
        ariaLabel={`${PERIOD_TEXT[granularity].adjective} ${METRIC_TEXT[metric].trend}: total and runtimes`}
        renderTooltipBody={renderTooltipBody}
      />
    </div>
  );
}
