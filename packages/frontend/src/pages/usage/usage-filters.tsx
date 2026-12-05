import {
  USAGE_FIRST_DATE,
  USAGE_LAST_DATE,
  type RuntimeKind,
  type UsageRangeInput,
  type UsageSource,
} from "@openducktor/contracts";
import { ChevronDown, Layers, RefreshCw } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  formatDate,
  formatUsageSourceLabel,
  hasMultipleUsageSourcesForAnyRuntime,
  METRIC_TEXT,
  orderUsageSources,
  USAGE_RUNTIME_LABELS,
  type UsageMetric,
} from "./usage-format";

export type RangeKind = UsageRangeInput["kind"];

/** A narrow page shows the short labels, so the range tabs fit on one line. */
const RANGE_OPTIONS: { kind: RangeKind; label: string; short: string }[] = [
  { kind: "last_7_days", label: "7 days", short: "7d" },
  { kind: "last_30_days", label: "30 days", short: "30d" },
  { kind: "last_90_days", label: "90 days", short: "90d" },
  { kind: "all_time", label: "All time", short: "All" },
  { kind: "custom", label: "Custom", short: "Custom" },
];

const ALL_RUNTIMES = "all";
const EMPTY_USAGE_SOURCES: readonly UsageSource[] = [];

/** The runtime or usage source of the report, as a menu beside the page title. */
export function RuntimeFilter({
  runtime,
  runtimes,
  sources = EMPTY_USAGE_SOURCES,
  selectedSourceId = null,
  onRuntime,
  onSource,
}: {
  runtime: RuntimeKind | null;
  runtimes: readonly RuntimeKind[];
  sources?: readonly UsageSource[];
  selectedSourceId?: string | null;
  onRuntime: (runtime: RuntimeKind | null) => void;
  onSource?: (sourceId: string | null, runtimeKind: RuntimeKind | null) => void;
}): ReactElement {
  const showSources = Boolean(onSource) && hasMultipleUsageSourcesForAnyRuntime(sources);
  const orderedSources = useMemo(
    () => (showSources ? orderUsageSources(sources) : []),
    [showSources, sources],
  );

  const options = useMemo<ComboboxOption[]>(() => {
    if (showSources) {
      return [
        {
          value: ALL_RUNTIMES,
          label: "All runtimes",
          icon: <Layers className="size-4 text-muted-foreground" />,
        },
        ...orderedSources.map((source) => ({
          value: `source:${source.id}`,
          label: formatUsageSourceLabel(source, orderedSources),
          icon: <AgentRuntimeIcon runtimeKind={source.runtimeKind} className="size-4" />,
        })),
      ];
    }
    return [
      {
        value: ALL_RUNTIMES,
        label: "All runtimes",
        icon: <Layers className="size-4 text-muted-foreground" />,
      },
      ...runtimes.map((candidate) => ({
        value: candidate,
        label: USAGE_RUNTIME_LABELS[candidate],
        icon: <AgentRuntimeIcon runtimeKind={candidate} className="size-4" />,
      })),
    ];
  }, [orderedSources, runtimes, showSources]);

  const activeSource =
    showSources && selectedSourceId
      ? (orderedSources.find((source) => source.id === selectedSourceId) ?? null)
      : null;
  const comboboxValue = activeSource
    ? `source:${activeSource.id}`
    : !showSources && runtime
      ? runtime
      : ALL_RUNTIMES;
  const triggerRuntime = activeSource?.runtimeKind ?? runtime;
  const triggerLabel = activeSource
    ? formatUsageSourceLabel(activeSource, orderedSources)
    : runtime
      ? USAGE_RUNTIME_LABELS[runtime]
      : "All runtimes";

  const disabled = showSources ? orderedSources.length === 0 : runtimes.length === 0;
  return (
    <Combobox
      value={comboboxValue}
      options={options}
      searchable={false}
      disabled={disabled}
      className="w-auto min-w-56 max-w-80"
      onValueChange={(value) => {
        if (value === ALL_RUNTIMES) {
          if (onSource) onSource(null, null);
          else onRuntime(null);
          return;
        }
        if (showSources && onSource && value.startsWith("source:")) {
          const id = value.slice("source:".length);
          const matched = orderedSources.find((source) => source.id === id) ?? null;
          onSource(matched ? matched.id : null, matched ? matched.runtimeKind : null);
          return;
        }
        onRuntime(runtimes.find((candidate) => candidate === value) ?? null);
      }}
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Runtime"
          disabled={disabled}
          className="-ml-2 gap-1.5 px-2 text-base font-semibold"
        >
          {triggerRuntime ? (
            <AgentRuntimeIcon runtimeKind={triggerRuntime} className="size-4" />
          ) : (
            <Layers className="size-4 text-muted-foreground" aria-hidden="true" />
          )}
          {triggerLabel}
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
        </Button>
      }
    />
  );
}

export function RangeTabs({
  rangeKind,
  onRangeKind,
}: {
  rangeKind: RangeKind;
  onRangeKind: (kind: RangeKind) => void;
}): ReactElement {
  return (
    <ToggleTabs
      aria-label="Date range"
      value={rangeKind}
      onValueChange={onRangeKind}
      // A narrow page gives the five ranges a full-width row of equal cells.
      className="grid w-full grid-cols-[repeat(4,minmax(2.5rem,1fr))_auto] gap-0.5 @lg:inline-flex @lg:w-fit @lg:gap-0"
    >
      {RANGE_OPTIONS.map((option) => (
        <ToggleTabsItem
          key={option.kind}
          value={option.kind}
          aria-label={option.label}
          className={option.kind === "custom" ? "px-3" : "px-1 @lg:px-3"}
        >
          <span className="@lg:hidden" aria-hidden="true">
            {option.short}
          </span>
          <span className="hidden @lg:inline" aria-hidden="true">
            {option.label}
          </span>
        </ToggleTabsItem>
      ))}
    </ToggleTabs>
  );
}

/** The dates of a custom range. It checks them before it applies them. */
export function CustomRangeForm({
  initial,
  onApply,
}: {
  initial: { start: string; end: string };
  onApply: (range: UsageRangeInput) => void;
}): ReactElement {
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!start || !end) {
      setProblem("Enter a start date and an end date.");
      return;
    }
    if ([start, end].some((date) => date < USAGE_FIRST_DATE || date > USAGE_LAST_DATE)) {
      setProblem(
        `Use dates from ${formatDate(USAGE_FIRST_DATE)} to ${formatDate(USAGE_LAST_DATE)}.`,
      );
      return;
    }
    if (end < start) {
      setProblem("The end date must be on or after the start date.");
      return;
    }
    setProblem(null);
    onApply({ kind: "custom", start, end });
  };
  return (
    // A narrow window puts both dates side by side and Apply under them.
    <form
      onSubmit={submit}
      className="grid grid-cols-2 items-end gap-2 @md:flex @md:flex-wrap"
      noValidate
    >
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        From
        <Input
          type="date"
          value={start}
          min={USAGE_FIRST_DATE}
          max={USAGE_LAST_DATE}
          onChange={(event) => setStart(event.target.value)}
          className="h-9 w-full @md:w-40"
          aria-invalid={problem !== null}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        To
        <Input
          type="date"
          value={end}
          min={USAGE_FIRST_DATE}
          max={USAGE_LAST_DATE}
          onChange={(event) => setEnd(event.target.value)}
          className="h-9 w-full @md:w-40"
          aria-invalid={problem !== null}
        />
      </label>
      <Button type="submit" variant="secondary" className="col-span-2 h-9 @md:col-span-1">
        Apply
      </Button>
      {problem ? (
        <p role="alert" className="col-span-2 basis-full text-xs text-destructive-muted">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

export function MetricTabs({
  metric,
  onMetric,
}: {
  metric: UsageMetric;
  onMetric: (metric: UsageMetric) => void;
}): ReactElement {
  return (
    <ToggleTabs aria-label="Metric" value={metric} onValueChange={onMetric}>
      <ToggleTabsItem value="tokens">{METRIC_TEXT.tokens.label}</ToggleTabsItem>
      <ToggleTabsItem value="cost">{METRIC_TEXT.cost.label}</ToggleTabsItem>
    </ToggleTabs>
  );
}

/** Reads the report again. Its tooltip gives the time of the shown result. */
export function RefreshButton({
  fetching,
  disabled,
  updatedText,
  onRefresh,
}: {
  fetching: boolean;
  disabled: boolean;
  updatedText: string | null;
  onRefresh: () => void;
}): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-9 rounded-lg bg-segmented-track text-muted-foreground hover:text-foreground"
          aria-label={fetching ? "Refreshing" : "Refresh"}
          onClick={onRefresh}
          disabled={disabled}
        >
          <RefreshCw className={cn("size-4", fetching && "animate-spin")} aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {fetching ? "Refreshing…" : (updatedText ?? "Refresh")}
      </TooltipContent>
    </Tooltip>
  );
}
