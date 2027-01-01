import type {
  RunnerSummary,
  UsageReport,
  UsageRuntimeCoverage,
  UsageSource,
  UsageSourceCoverage,
} from "@openducktor/contracts";
import { CircleCheck, CircleDashed, LoaderCircle, TriangleAlert } from "lucide-react";
import type { ReactElement } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { cn } from "@/lib/utils";
import {
  formatDateTime,
  formatUsageSourceLabel,
  orderUsageSources,
  runnerOfId,
  splitsBySource,
  USAGE_RUNTIME_LABELS,
  USAGE_RUNTIMES,
} from "./usage-format";
import { SectionHeading } from "./usage-parts";
import type { UsageReportState } from "./use-usage-report";

const COVERAGE_STATE = {
  complete: { label: "All history read", icon: CircleCheck, className: "text-success-muted" },
  partial: { label: "Some history unread", icon: TriangleAlert, className: "text-warning-muted" },
  no_history: { label: "No history", icon: CircleDashed, className: "text-muted-foreground" },
} satisfies Record<
  UsageRuntimeCoverage["state"],
  { label: string; icon: typeof CircleCheck; className: string }
>;

type CoverageRow = {
  key: string;
  runtime: UsageRuntimeCoverage["runtime"];
  label: string;
  state: UsageRuntimeCoverage["state"];
  issues: UsageRuntimeCoverage["issues"];
};

/** The histories of one runner, or of the whole report without a runner name. */
type CoverageGroup = { key: string; runner: RunnerSummary | null; rows: CoverageRow[] };

/** The coverage of each source of one runner, named apart from its other sources. */
const sourceRowsOf = (
  sources: readonly UsageSource[],
  sourceCoverage: readonly UsageSourceCoverage[],
): CoverageRow[] => {
  const coverageBySource = new Map(sourceCoverage.map((entry) => [entry.source, entry]));
  return orderUsageSources(sources).flatMap((source): CoverageRow[] => {
    const entry = coverageBySource.get(source.id);
    if (!entry) return [];
    return [
      {
        key: source.id,
        runtime: source.runtimeKind,
        label: formatUsageSourceLabel(source, sources),
        state: entry.state,
        issues: entry.issues,
      },
    ];
  });
};

/** The coverage of a report: one group, or one group for each of its runners. */
const coverageGroupsOf = (
  report: UsageReport,
  runners: readonly RunnerSummary[],
  /** True to name a single runner too, because others join the report. */
  nameRunner: boolean,
): CoverageGroup[] => {
  const { sources = [], sourceCoverage = [] } = report;
  const bySource = Map.groupBy(sources, (source) => runnerOfId(source.id));
  const groups = [...bySource].flatMap(([runnerId, own]): CoverageGroup[] => {
    const rows = sourceRowsOf(own, sourceCoverage);
    const runner = runners.find((entry) => entry.runnerId === runnerId) ?? null;
    return rows.length > 0 ? [{ key: runnerId, runner, rows }] : [];
  });
  if (
    groups.length > 1 ||
    (groups.length === 1 && nameRunner) ||
    (groups.length === 1 && splitsBySource(sources))
  )
    return groups;
  const rows = USAGE_RUNTIMES.flatMap((runtime) =>
    report.coverage
      .filter((entry) => entry.runtime === runtime)
      .map((entry) => ({
        key: entry.runtime,
        runtime: entry.runtime,
        label: USAGE_RUNTIME_LABELS[entry.runtime],
        state: entry.state,
        issues: entry.issues,
      })),
  );
  return [{ key: "report", runner: null, rows }];
};

/** Each history with its state. The check alone says that all of a history was read. */
function CoverageRows({ rows }: { rows: readonly CoverageRow[] }): ReactElement {
  return (
    <ul className="flex min-w-0 flex-wrap gap-x-6 gap-y-2 text-sm">
      {rows.map((entry) => {
        const state = COVERAGE_STATE[entry.state];
        const Icon = state.icon;
        return (
          <li key={entry.key} className="flex items-center gap-2">
            <AgentRuntimeIcon runtimeKind={entry.runtime} className="size-4" />
            <span className="font-medium">{entry.label}</span>
            <span className={cn("inline-flex items-center gap-1 text-xs", state.className)}>
              <Icon className="size-3.5" aria-hidden="true" />
              <span className={entry.state === "complete" ? "sr-only" : undefined}>
                {state.label}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const RUNNER_ROW =
  "grid grid-cols-1 items-center gap-x-6 gap-y-2 py-3 @2xl:grid-cols-[12rem_minmax(0,1fr)]";

function CoverageRunner({
  name,
  status,
}: {
  name: string;
  status: RunnerSummary["status"] | undefined;
}): ReactElement {
  return (
    <span className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
      <RunnerIcon status={status} className="size-4" />
      <span className="truncate" title={name}>
        {name}
      </span>
    </span>
  );
}

/** What each history covers, by runner when there are several, and what the cost means. */
export function UsageCoverage({
  report,
  runners,
  pending,
}: {
  report: UsageReport;
  runners: readonly RunnerSummary[];
  /** The runners that still read. */
  pending: UsageReportState["pending"];
}): ReactElement {
  const groups = coverageGroupsOf(report, runners, pending.length > 0);
  const showRunners = groups.length + pending.length > 1;
  const rows = groups.flatMap((group) => group.rows);
  const issues = groups.flatMap(({ runner, rows: own }) =>
    own.flatMap((entry) =>
      entry.issues.map((issue) => ({
        key: entry.key,
        runner: showRunners ? runner?.displayName : undefined,
        ...issue,
      })),
    ),
  );
  const allRead = rows.length > 0 && rows.every((entry) => entry.state === "complete");
  return (
    <section aria-labelledby="usage-sources" className="flex flex-col gap-2">
      <SectionHeading id="usage-sources" title="Sources" />
      {showRunners ? (
        <ul className="flex flex-col divide-y divide-border/60">
          {groups.map(({ key, runner, rows: own }) => (
            <li key={key} className={RUNNER_ROW}>
              <CoverageRunner name={runner?.displayName ?? key} status={runner?.status} />
              <CoverageRows rows={own} />
            </li>
          ))}
          {pending.map(({ runnerId, displayName }) => (
            <li key={runnerId} className={RUNNER_ROW}>
              <CoverageRunner
                name={displayName}
                status={runners.find((runner) => runner.runnerId === runnerId)?.status}
              />
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                Reading history…
              </span>
            </li>
          ))}
        </ul>
      ) : allRead ? (
        // One quiet line when every source's history was read.
        <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-success-muted" aria-hidden="true" />
          All history read: {rows.map((entry) => entry.label).join(", ")}
        </p>
      ) : (
        <CoverageRows rows={rows} />
      )}
      {issues.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {issues.map((issue) => (
            <li
              key={`${issue.key}-${issue.code}-${issue.message}`}
              className="text-xs text-muted-foreground"
            >
              {issue.runner ? `${issue.runner} · ` : null}
              {issue.message}
              {issue.nextAction ? ` ${issue.nextAction}` : null}
            </li>
          ))}
        </ul>
      ) : null}
      <PricingNote pricing={report.pricing} />
    </section>
  );
}

/** Where the rates of the cost estimate come from, and any problem with them. */
function PricingNote({ pricing }: { pricing: UsageReport["pricing"] }): ReactElement {
  return (
    <div className="flex max-w-3xl flex-col gap-1 text-xs text-muted-foreground">
      {pricing.issue ? (
        <p className="flex items-start gap-1.5 text-warning-muted">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          {pricing.issue}
        </p>
      ) : null}
      {/* The tables show a cost column in both metrics, so the note always explains it. */}
      <p>
        {pricing.updatedAt
          ? `Cost estimates use the API rates of ${pricing.source}, updated ${formatDateTime(pricing.updatedAt)}. A dash means that ${pricing.source} lists no rate.`
          : "Without API rates, costs show a dash."}{" "}
        Not a bill: subscriptions and quota use are not included.
      </p>
    </div>
  );
}
