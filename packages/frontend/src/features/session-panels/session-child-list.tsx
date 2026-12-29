import { type ComponentProps, type ReactElement, useState } from "react";
import {
  formatElapsedAgo,
  useMinuteClockLabel,
} from "@openducktor/frontend-core/lib/relative-time";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { isActiveSubagentRowState } from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import { useSubagentRowDuration } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { ChevronRight } from "lucide-react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { SessionDetailsSectionHeader } from "@/components/features/agents/session-details-section-header";
import { RunningStatusDot } from "@/components/ui/running-status-dot";
import { cn } from "@/lib/utils";
import {
  childState,
  subagentClock,
  type ChildRuntime,
  type NativeRow,
  type SessionChildRow,
} from "./session-child-rows";

export function ChildRuntimeIcon({
  runtime,
  showProfile = false,
  iconClassName = "size-3.5",
}: {
  runtime: ChildRuntime;
  showProfile?: boolean;
  iconClassName?: string;
}): ReactElement {
  const profiles = useHostRuntimeProfiles(runtime.runnerId);
  const badge = resolveSessionProfileBadge({
    runtimeKind: runtime.runtimeKind,
    runtimeProfileId: runtime.runtimeProfileId,
    profiles,
  });
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1"
      title={badge.ariaLabel}
      role="img"
      aria-label={badge.ariaLabel}
    >
      <AgentRuntimeIcon runtimeKind={runtime.runtimeKind} className={iconClassName} />
      {showProfile && badge.kind !== "none" && (
        <span className="max-w-20 truncate text-[11px] text-muted-foreground">{badge.text}</span>
      )}
    </span>
  );
}

function SideChatTime({ lastActivityAt }: { lastActivityAt: number }) {
  return useMinuteClockLabel((now) => formatElapsedAgo(now - lastActivityAt));
}

function SubagentTime({ row }: { row: NativeRow }) {
  return useSubagentRowDuration(
    isActiveSubagentRowState(row.state) ? row.startedAtMs : undefined,
    row.durationMs,
    subagentClock,
  );
}

export function SessionChildRows({
  title,
  rows,
  onOpen,
  inDetails = false,
}: {
  title: string;
  rows: readonly SideChatRow[];
  onOpen?: ((row: SideChatRow) => void) | undefined;
  /** A compact list with a header that folds it. */
  inDetails?: boolean;
}): ReactElement | null {
  const [expanded, setExpanded] = useState(true);
  if (!rows.length) return null;
  const running = rows.filter((row) => row.state === "running").length;
  const summary = running ? `${running} running` : rows.length;
  return (
    <section aria-label={title} className={inDetails ? "py-1.5" : "space-y-1 p-2"}>
      {inDetails ? (
        <SessionDetailsSectionHeader
          title={title}
          summary={summary}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((previous) => !previous)}
        />
      ) : (
        <div className="flex items-center justify-between px-2 py-1 text-xs font-medium text-muted-foreground">
          <h3>{title}</h3>
          <span>{summary}</span>
        </div>
      )}
      {expanded && <SessionChildList rows={rows} onOpen={onOpen} compact={inDetails} />}
    </section>
  );
}

function SessionChildList({
  rows,
  onOpen,
  compact,
}: {
  rows: readonly SideChatRow[];
  onOpen: ((row: SideChatRow) => void) | undefined;
  compact: boolean;
}): ReactElement {
  return (
    <ul className={compact ? "space-y-0.5 px-1.5" : "space-y-1"}>
      {rows.map((row) => (
        <li key={row.sideChat.id}>
          <SessionChildRowButton row={row} onOpen={onOpen} compact={compact} />
        </li>
      ))}
    </ul>
  );
}

/** The label of the state of a row, such as "Running" or the run status of an OpenDucktor subagent. */
const childRowStateLabel = (row: SessionChildRow): string =>
  ("statusLabel" in row && row.statusLabel) || childState[row.state].label;

/** One subagent or side chat. A compact row shows its state as a dot before its runtime. */
export function SessionChildRowButton<Row extends SessionChildRow>({
  row,
  onOpen,
  compact,
  ...props
}: {
  row: Row;
  onOpen: ((row: Row) => void) | undefined;
  compact: boolean;
} & Omit<ComponentProps<"button">, "className" | "onClick" | "disabled" | "type">): ReactElement {
  const label = childRowStateLabel(row);
  const canOpen = onOpen !== undefined && (!("target" in row) || row.target !== null);
  return (
    <button
      {...props}
      type="button"
      // A row that cannot open stays reachable by keyboard, so a screen reader reads its state.
      aria-disabled={canOpen ? undefined : true}
      onClick={canOpen && onOpen ? () => onOpen(row) : undefined}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-disabled:cursor-default",
        compact ? "h-8 px-2.5" : "px-2 py-1.5",
        row.state === "waiting_for_input"
          ? "bg-warning-surface not-aria-disabled:hover:bg-warning-surface-hover"
          : "not-aria-disabled:hover:bg-accent",
      )}
    >
      {compact && <ChildStatusDot state={row.state} label={label} />}
      <ChildRuntimeIcon runtime={row} showProfile />
      <ChildRowText row={row} compact={compact} label={label} />
      {compact && <PendingCount count={row.pendingCount} />}
      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
        <ChildRowTime row={row} />
      </span>
      {/* A row that cannot open keeps the space, so the times of all rows line up. */}
      {onOpen && (
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3.5 shrink-0 text-muted-foreground", !canOpen && "invisible")}
        />
      )}
    </button>
  );
}

function ChildRowText({
  row,
  compact,
  label,
}: {
  row: SessionChildRow;
  compact: boolean;
  label: string;
}): ReactElement {
  return (
    <span className="min-w-0 flex-1">
      <span title={row.title} className="block truncate text-[13px] font-medium text-foreground">
        {row.title}
      </span>
      {!compact && (
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className={cn("size-1.5 shrink-0 rounded-full", childState[row.state].dot)} />
          {label}
          {row.pendingCount > 0 && <span>({row.pendingCount})</span>}
        </span>
      )}
    </span>
  );
}

function PendingCount({ count }: { count: number }): ReactElement | null {
  if (count === 0) return null;
  return (
    <span className="shrink-0 text-[11px] font-medium tabular-nums text-warning-muted">
      {count}{" "}
      <span className="sr-only">{count === 1 ? "pending request" : "pending requests"}</span>
    </span>
  );
}

function ChildRowTime({ row }: { row: SessionChildRow }) {
  return "sideChat" in row ? (
    <SideChatTime lastActivityAt={row.lastActivityAt} />
  ) : (
    <SubagentTime row={row} />
  );
}

function ChildStatusDot({
  state,
  label,
}: {
  state: SessionChildRow["state"];
  label: string;
}): ReactElement {
  const { dot } = childState[state];
  return (
    <span role="img" aria-label={label} title={label} className="flex size-2.5 shrink-0">
      {state === "running" ? (
        <RunningStatusDot />
      ) : (
        <span className={cn("size-full rounded-full", state === "idle" ? "bg-status-read" : dot)} />
      )}
    </span>
  );
}
