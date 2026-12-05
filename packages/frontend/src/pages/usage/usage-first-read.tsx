import type { RuntimeKind, UsageIndexProgress, UsageSource } from "@openducktor/contracts";
import { CircleCheck } from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import {
  formatCount,
  formatCountOf,
  formatShare,
  formatUsageSourceLabel,
  hasMultipleUsageSourcesForAnyRuntime,
  orderUsageSources,
  USAGE_RUNTIME_COLORS,
  USAGE_RUNTIME_LABELS,
  usageSeriesColor,
} from "./usage-format";
import type { UsageProgressState } from "./use-usage-progress";

type RuntimeProgress = UsageIndexProgress["runtimes"][number];

/** The sessions read of all runtimes, with their total once every runtime knows its total. */
const sessionsOf = (runtimes: readonly RuntimeProgress[]) => {
  let done = 0;
  let total: number | null = 0;
  for (const { sessions } of runtimes) {
    done += sessions.done;
    total = total === null || sessions.total === null ? null : total + sessions.total;
  }
  return { done, total };
};

const sessionsText = ({ done, total }: RuntimeProgress["sessions"]): string => {
  if (total !== null) return `${formatCount(done)} of ${formatCountOf(total, "session")}`;
  return done === 0
    ? "Counting sessions…"
    : `${formatCountOf(done, "session")} read, counting the rest…`;
};

const formatElapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** The time since the page saw the first progress event. It updates each second. */
function Elapsed({ sinceMs }: { sinceMs: number }): ReactElement {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatElapsed(now - sinceMs)}</>;
}

const RING_RADIUS = 26;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** A ring that fills with the overall share. */
function ProgressRing({ fraction }: { fraction: number }): ReactElement {
  return (
    <div
      role="progressbar"
      aria-label="Usage history read"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
      className="relative flex size-16 shrink-0 items-center justify-center"
    >
      <svg viewBox="0 0 64 64" className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle
          cx="32"
          cy="32"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="4"
          className="stroke-muted"
        />
        <circle
          cx="32"
          cy="32"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={RING_LENGTH}
          strokeDashoffset={RING_LENGTH * (1 - fraction)}
          className="stroke-foreground transition-[stroke-dashoffset] duration-500 ease-out"
        />
      </svg>
      <span className="text-sm font-semibold tabular-nums">{`${Math.floor(fraction * 100)}%`}</span>
    </div>
  );
}

/** One runtime or usage source: its bar in its series color, its share, and its sessions. */
function RuntimeRow({
  entry,
  label,
  color,
  note,
}: {
  entry: RuntimeProgress;
  label?: string;
  color?: string;
  /** Replaces the sessions line of a runtime that the read has no sources of. */
  note?: string | undefined;
}): ReactElement {
  const rowLabel = label ?? USAGE_RUNTIME_LABELS[entry.runtime];
  const rowColor = color ?? USAGE_RUNTIME_COLORS[entry.runtime];
  return (
    <li className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 py-3">
      <AgentRuntimeIcon runtimeKind={entry.runtime} className="size-5" />
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="truncate text-sm font-medium">{rowLabel}</span>
        <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {entry.done ? (
            <>
              <CircleCheck className="size-3.5 text-success-muted" aria-hidden="true" />
              Done
            </>
          ) : (
            formatShare(entry.progress)
          )}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${rowLabel} history read`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(entry.progress * 100)}
        className="col-start-2 h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full origin-left rounded-full transition-transform duration-500 ease-out"
          style={{
            backgroundColor: rowColor,
            transform: `scaleX(${entry.progress})`,
          }}
        />
      </div>
      <p className="col-start-2 text-xs text-muted-foreground tabular-nums">
        {note ?? sessionsText(entry.sessions)}
      </p>
    </li>
  );
}

const emptyRuntimeNote = (preparing: boolean, first: boolean): string => {
  if (preparing) return "Finding sessions…";
  return first ? "No history" : "Up to date";
};

const firstReadHeading = (preparing: boolean, summarizing: boolean): string => {
  if (preparing) return "Finding your agent history";
  return summarizing ? "Building the daily totals" : "Reading your agent history";
};

const EMPTY_USAGE_SOURCES: readonly UsageSource[] = [];

type FirstReadRow = {
  key: string;
  entry: RuntimeProgress;
  label?: string;
  color?: string;
  note?: string | undefined;
};

const buildFirstReadRows = (
  progress: UsageProgressState["progress"],
  runtimes: readonly RuntimeKind[],
  sources: readonly UsageSource[],
  preparing: boolean,
): FirstReadRow[] => {
  const effectiveSources =
    sources.length > 0 ? sources : (progress.availableSources ?? EMPTY_USAGE_SOURCES);
  if (hasMultipleUsageSourcesForAnyRuntime(effectiveSources)) {
    const progressBySource = new Map(
      (progress.sources ?? []).map((entry) => [entry.source, entry]),
    );
    const indexByKind = new Map<RuntimeKind, number>();
    return orderUsageSources(effectiveSources).map((source): FirstReadRow => {
      const idx = indexByKind.get(source.runtimeKind) ?? 0;
      indexByKind.set(source.runtimeKind, idx + 1);
      const matched = progressBySource.get(source.id);
      return {
        key: source.id,
        label: formatUsageSourceLabel(source, effectiveSources),
        color: usageSeriesColor(source.runtimeKind, idx),
        entry: matched
          ? {
              runtime: source.runtimeKind,
              progress: matched.progress,
              done: matched.done,
              sessions: matched.sessions,
            }
          : {
              runtime: source.runtimeKind,
              progress: preparing ? 0 : 1,
              done: !preparing,
              sessions: { done: 0, total: 0 },
            },
        note: matched ? undefined : emptyRuntimeNote(preparing, progress.first),
      };
    });
  }
  // Every enabled runtime keeps its row, so the card keeps its size from the first event on.
  const entries = new Map(progress.runtimes.map((entry) => [entry.runtime, entry]));
  return runtimes.map((runtime) => {
    const entry = entries.get(runtime);
    if (entry) return { key: runtime, entry, note: undefined };
    return {
      key: runtime,
      entry: {
        runtime,
        progress: preparing ? 0 : 1,
        done: !preparing,
        sessions: { done: 0, total: 0 },
      },
      note: emptyRuntimeNote(preparing, progress.first),
    };
  });
};

/**
 * The first read of a large history: the overall share, the sessions read so far, and one row
 * for each enabled runtime. Later reads parse only new activity and never show it.
 */
export function UsageFirstRead({
  state,
  runtimes,
  sources = EMPTY_USAGE_SOURCES,
}: {
  state: UsageProgressState;
  runtimes: readonly RuntimeKind[];
  sources?: readonly UsageSource[];
}): ReactElement {
  const { progress, seenSinceMs, summarizing } = state;
  const preparing = progress.phase === "preparing";
  const rows = buildFirstReadRows(progress, runtimes, sources, preparing);
  const sessions = sessionsOf(progress.runtimes);
  return (
    <section
      aria-labelledby="usage-first-read"
      className="mx-auto flex w-full max-w-2xl flex-col gap-6 rounded-xl border border-border bg-card p-6 shadow-xs @2xl:p-8"
    >
      <div className="flex items-start gap-5">
        <ProgressRing fraction={state.share} />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="usage-first-read" className="text-base font-semibold" aria-live="polite">
            {firstReadHeading(preparing, summarizing)}
          </h2>
          <p className="text-sm text-muted-foreground">
            {summarizing
              ? "All history is read. Usage now sums it by day, model, and project."
              : "Usage reads the history of this host once. Later visits read only new activity."}
          </p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-4 rounded-lg bg-muted/40 px-4 py-3">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Sessions read</dt>
          <dd className="flex items-baseline gap-1.5 tabular-nums">
            <span className="text-2xl font-semibold tracking-tight">
              {formatCount(sessions.done)}
            </span>
            {sessions.total === null || preparing ? null : (
              <span className="text-sm text-muted-foreground">
                of {formatCount(sessions.total)}
              </span>
            )}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Elapsed</dt>
          <dd className="text-2xl font-semibold tracking-tight tabular-nums">
            <Elapsed sinceMs={seenSinceMs} />
          </dd>
        </div>
      </dl>
      <ul className="flex flex-col divide-y divide-border">
        {rows.map(({ key, entry, label, color, note }) => (
          <RuntimeRow
            key={key}
            entry={entry}
            {...(label ? { label } : {})}
            {...(color ? { color } : {})}
            note={note}
          />
        ))}
      </ul>
    </section>
  );
}
