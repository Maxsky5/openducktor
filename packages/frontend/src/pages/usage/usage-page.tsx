import {
  REMOTE_USAGE_RUNNERS_CAPABILITY,
  type RuntimeKind,
  type UsageRangeInput,
  type UsageReport,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { describeRemoteConnectionFailure } from "@openducktor/frontend-core/lib/remote-connection-failure";
import { LoaderCircle, ServerOff, TriangleAlert } from "lucide-react";
import { memo, type ReactElement, type ReactNode, useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { UsageBreakdown } from "./usage-breakdown";
import { UsageCoverage } from "./usage-coverage";
import { UsageFirstRead } from "./usage-first-read";
import {
  CustomRangeForm,
  MetricTabs,
  RangeTabs,
  type RangeKind,
  RefreshButton,
  RunnerFilter,
  RuntimeFilter,
} from "./usage-filters";
import {
  formatRange,
  formatTime,
  pendingSeries,
  reportSeries,
  type UsageMetric,
} from "./usage-format";
import { UsagePageFrame } from "./usage-layout";
import { UsageHighlights } from "./usage-highlights";
import { UsageOverview } from "./usage-overview";
import { UsagePageSkeleton } from "./usage-page-skeleton";
import { emptyStateOf, hasActivity } from "./usage-report";
import { shareOfRunners } from "./usage-progress";
import { UsageTokenTypes } from "./usage-token-types";
import { useMinimumLoader } from "@openducktor/frontend-core/lib/use-minimum-loader";
import type { UsageProgressState } from "./use-usage-progress";
import { type UsageReportState, useUsageReport } from "./use-usage-report";

/** The reason of a failed read and, when the host gives one, what to do next. */
const errorText = (error: Error): string => {
  const { message, nextAction } = describeRemoteConnectionFailure(error);
  return nextAction ? `${message} ${nextAction}` : message;
};

function UsageMessage({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactElement;
  title: string;
  children: ReactElement | string;
  action?: ReactElement;
}): ReactElement {
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-16 text-center"
    >
      <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        {icon}
      </span>
      <div className="flex max-w-md flex-col gap-1">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
      {action}
    </div>
  );
}

/**
 * The report sections. A fetch that only changes the fetch state of the page does not render them
 * again: the query keeps the same report object until a new result arrives.
 */
const UsageReportView = memo(function UsageReportView({
  report,
  byRunner,
  runners,
  pending,
  awaitedRuntimes,
  selectedRunnerId,
  metric,
}: {
  report: UsageReport;
  byRunner: UsageReportState["byRunner"];
  runners: UsageReportState["runners"];
  pending: UsageReportState["pending"];
  /** The runtimes to show while runners still read. */
  awaitedRuntimes: readonly RuntimeKind[];
  selectedRunnerId: string | null;
  metric: UsageMetric;
}): ReactElement {
  const series = useMemo(
    () => (pending.length > 0 ? pendingSeries(report, awaitedRuntimes) : reportSeries(report)),
    [awaitedRuntimes, pending, report],
  );
  if (!hasActivity(report)) {
    // The only computer needs no name.
    const covered =
      runners.length > 1
        ? runners.filter(({ runnerId }) => !selectedRunnerId || runnerId === selectedRunnerId)
        : [];
    const { title, text } = emptyStateOf(report, covered);
    return (
      <div className="flex flex-col gap-10">
        <UsageMessage icon={<ServerOff className="size-5" />} title={title}>
          {text}
        </UsageMessage>
        {report.coverage.length > 0 ? (
          <UsageCoverage report={report} runners={runners} pending={pending} />
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-12">
      <UsageOverview report={report} series={series} metric={metric} />
      <UsageHighlights report={report} metric={metric} />
      <UsageTokenTypes figure={report.totals} />
      <UsageBreakdown
        report={report}
        series={series}
        byRunner={byRunner}
        runners={runners}
        pending={pending}
        metric={metric}
      />
      <UsageCoverage report={report} runners={runners} pending={pending} />
    </div>
  );
});

/** A failed refresh keeps the last result of the same selection and marks it stale. */
function StaleResultAlert({
  report,
  error,
  onRetry,
}: {
  report: UsageReport;
  error: Error;
  onRetry: () => void;
}): ReactElement {
  return (
    <Alert variant="warning" className="flex-wrap items-center px-4 py-3 [&>svg]:mt-0">
      <TriangleAlert aria-hidden="true" />
      <AlertDescription className="flex-1">
        Showing the result from {formatTime(report.resultAt)}. The refresh failed:{" "}
        {errorText(error)}
      </AlertDescription>
      <Button type="button" size="sm" variant="warning" onClick={onRetry}>
        Retry
      </Button>
    </Alert>
  );
}

/** What replaces the skeleton fades in. A key change, such as an error after the card, fades again. */
function Reveal({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="motion-safe:animate-[usage-enter_320ms_var(--motion-ease-out)]">{children}</div>
  );
}

const NO_RUNTIMES: readonly RuntimeKind[] = [];

function UsageResult({
  state,
  metric,
}: {
  state: UsageReportState;
  metric: UsageMetric;
}): ReactElement {
  const { report, error, progress, offeredRuntimes, selectedRuntime, pending } = state;
  // A stable value while nothing is pending, so a fetch does not render the report again.
  const awaitedRuntimes = useMemo(() => {
    if (pending.length === 0) return NO_RUNTIMES;
    return selectedRuntime ? [selectedRuntime] : offeredRuntimes;
  }, [offeredRuntimes, pending, selectedRuntime]);
  // Without data, the skeleton shows at once and stays for at least half a second.
  const skeleton = useMinimumLoader(
    !state.noResult && report === undefined && error === null && progress === null,
  );
  if (state.noResult && !error)
    return (
      <UsageMessage icon={<ServerOff className="size-5" />} title="Usage unavailable">
        {state.missing.length
          ? "Reconnect a runner or correct the reported errors and refresh."
          : "Register a runner in Settings to read usage."}
      </UsageMessage>
    );
  if (skeleton) return <UsagePageSkeleton />;
  if (report)
    return (
      <Reveal key="report">
        <UsageReportView
          report={report}
          byRunner={state.byRunner}
          runners={state.runners}
          pending={state.pending}
          awaitedRuntimes={awaitedRuntimes}
          selectedRunnerId={state.selectedRunnerId}
          metric={metric}
        />
      </Reveal>
    );
  if (state.unavailable)
    return (
      <Reveal key="unavailable">
        <UsageMessage icon={<ServerOff className="size-5" />} title="This host does not have Usage">
          Update OpenDucktor on the host, then open Usage again.
        </UsageMessage>
      </Reveal>
    );
  if (error)
    return (
      <Reveal key="error">
        <UsageMessage
          icon={<TriangleAlert className="size-5" />}
          title="Usage could not be read"
          action={
            <Button type="button" variant="outline" size="sm" onClick={state.refetch}>
              Retry
            </Button>
          }
        >
          {errorText(error)}
        </UsageMessage>
      </Reveal>
    );
  // A read that parses new history reports its progress.
  return progress ? (
    <Reveal key="progress">
      <UsageFirstRead state={progress} runtimes={offeredRuntimes} sources={state.usageSources} />
    </Reveal>
  ) : (
    <UsagePageSkeleton />
  );
}

/** The dates that the custom range form starts with. */
const customRangeOf = (range: UsageRangeInput, report: UsageReport | undefined) => {
  if (range.kind === "custom") return { start: range.start, end: range.end };
  return report ? report.range : { start: "", end: "" };
};

/** The dates and time of the shown result, or a loading line while another selection loads. */
function ResultLine({
  report,
  loading,
  pending,
  progress,
  updatedText,
}: {
  report: UsageReport | undefined;
  loading: boolean;
  pending: UsageReportState["pending"];
  progress: UsageProgressState | null;
  updatedText: string | null;
}): ReactElement | null {
  if (loading || (report && (progress || pending.length > 0)))
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        {progressText(progress, pending) ?? "Loading the selected usage…"}
      </p>
    );
  if (!report) return null;
  return (
    <p className="text-xs text-muted-foreground" title={`Dates in ${report.timeZone}`}>
      <span className="whitespace-nowrap">{formatRange(report.range.start, report.range.end)}</span>
      {updatedText ? <span className="whitespace-nowrap"> · {updatedText}</span> : null}
    </p>
  );
}

/** A short line of the parse work while a shown result waits for new history. */
const progressText = (
  state: UsageProgressState | null,
  pending: UsageReportState["pending"],
): string | null => {
  if (pending.length > 0) {
    const ids = pending.map((runner) => runner.runnerId);
    const percent = state ? Math.floor(shareOfRunners(state.carried, ids) * 100) : 0;
    const share = percent > 0 ? ` · ${percent}%` : "…";
    return `Reading ${runnerNames.format(pending.map((runner) => runner.displayName))}${share}`;
  }
  if (!state) return null;
  return state.summarizing
    ? "Building the daily totals…"
    : `Reading new history · ${Math.floor(state.share * 100)}%`;
};

const runnerNames = new Intl.ListFormat("en", { type: "conjunction" });

function MissingRunners({ missing }: Pick<UsageReportState, "missing">) {
  if (!missing.length) return null;
  const offline = missing.filter((row) => row.status === "offline").map((row) => row.displayName);
  const failures = missing.filter((row) => row.status !== "offline");
  return (
    <Alert variant="warning">
      <TriangleAlert aria-hidden="true" />
      <AlertDescription className="space-y-1 break-words">
        {offline.length > 0 ? (
          <p>
            {runnerNames.format(offline)}{" "}
            {offline.length === 1
              ? "is offline. Reconnect this runner to include its usage."
              : "are offline. Reconnect these runners to include their usage."}
          </p>
        ) : null}
        {failures.map((row) => (
          <p key={row.runnerId}>
            {row.displayName} · {row.message}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}

/** Usage of every enabled and configured runtime on the selected host. */
export function UsagePage(): ReactElement {
  const [rangeKind, setRangeKind] = useState<RangeKind>("last_30_days");
  const [metric, setMetric] = useState<UsageMetric>("tokens");
  const usage = useUsageReport();
  const runnerFilter = useHostCapability(REMOTE_USAGE_RUNNERS_CAPABILITY);
  const { report, loadingSelection, offeredRuntimes, range, selectedRuntime } = usage;

  const chooseRange = (kind: RangeKind) => {
    setRangeKind(kind);
    if (kind !== "custom") usage.selectRange({ kind });
  };
  const updatedText = report ? `Updated ${formatTime(report.resultAt)}` : null;

  return (
    <UsagePageFrame>
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
            <h1 className="text-xl font-semibold tracking-tight">Usage</h1>
            <span className="ml-1 text-faint-60" aria-hidden="true">
              /
            </span>
            <RuntimeFilter
              runtime={selectedRuntime}
              runtimes={offeredRuntimes}
              sources={usage.usageSources}
              selectedSourceId={usage.selectedSourceId}
              onRuntime={usage.selectRuntime}
              onSource={usage.selectSource}
            />
            {runnerFilter && usage.runners.length > 1 ? (
              <RunnerFilter
                runners={usage.runners}
                selectedRunnerId={usage.selectedRunnerId}
                onRunner={usage.selectRunner}
              />
            ) : null}
          </div>
          <ResultLine
            report={report}
            loading={loadingSelection}
            pending={usage.pending}
            progress={usage.progress}
            updatedText={updatedText}
          />
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <RangeTabs rangeKind={rangeKind} onRangeKind={chooseRange} />
          <MetricTabs metric={metric} onMetric={setMetric} />
          <RefreshButton
            fetching={usage.refreshFetching}
            disabled={usage.refreshDisabled}
            updatedText={updatedText}
            onRefresh={usage.refetch}
          />
        </div>
      </header>
      {rangeKind === "custom" ? (
        // The form keeps its draft while filters change and reads run; it starts from the
        // applied range when the user opens it.
        <CustomRangeForm initial={customRangeOf(range, report)} onApply={usage.selectRange} />
      ) : null}
      <MissingRunners missing={usage.missing} />
      {usage.filterErrors.map((message) => (
        <p key={message} role="alert" className="text-xs text-destructive">
          Usage filters unavailable. {message}
        </p>
      ))}
      {report && usage.error ? (
        <StaleResultAlert report={report} error={usage.error} onRetry={usage.refetch} />
      ) : null}
      {/* The previous result dims while the next one loads. The delay keeps a fast read from
          flashing. */}
      <div
        aria-busy={loadingSelection}
        className={cn(
          "transition-opacity duration-200",
          loadingSelection ? "pointer-events-none opacity-50 delay-150" : "opacity-100",
        )}
      >
        <UsageResult state={usage} metric={metric} />
      </div>
    </UsagePageFrame>
  );
}
