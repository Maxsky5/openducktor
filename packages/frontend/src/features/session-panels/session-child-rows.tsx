import {
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { formatElapsedAgo, useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  listSessionSubagents,
  subagentDisplayName,
  readSubagentDurationMs,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import {
  useAgentSessionField,
  useAgentSessionVisiblePendingInput,
} from "@openducktor/frontend-core/sessions/session-store-hooks";
import type { SubagentPendingInputCounts } from "@openducktor/frontend-core/sessions/transcript/subagent-pending-input-counts";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { ChevronRight } from "lucide-react";
import { createContext, type ReactElement, useMemo, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { SessionDetailsSectionHeader } from "@/components/features/agents/session-details-section-header";
import { RunningStatusDot } from "@/components/ui/running-status-dot";
import { cn } from "@/lib/utils";

export type ChildRuntime = {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
};
export type NativeRow = ChildRuntime & {
  key: string;
  title: string;
  state: "running" | "waiting_for_input" | "done" | "failed";
  pendingCount: number;
  durationMs: number | null;
  startedAtMs?: number | undefined;
  owner: AgentSessionTranscriptTarget;
  target: AgentSessionTranscriptTarget | null;
  status: SubagentMeta["status"];
  targetKey: string | null;
};
export const OpenSubagentContext = createContext<((row: NativeRow) => void) | null>(null);
export type SessionChildRow = SideChatRow | NativeRow;

function nativeState(status: SubagentMeta["status"], pendingCount: number): NativeRow["state"] {
  if (pendingCount) return "waiting_for_input";
  if (status === "error") return "failed";
  return status === "running" || status === "pending" ? "running" : "done";
}

export function nativeRow(
  meta: SubagentMeta,
  parentSession: AgentSessionTranscriptTarget,
  pending?: SubagentPendingInputCounts,
): NativeRow {
  const target = toSubagentTranscriptTarget({ ...meta, parentSession });
  const runtime = meta.sourceSession ?? parentSession;
  const scope = target?.sessionScope;
  const identity = target && agentSessionIdentityKey(target);
  const pendingCount =
    identity && pending
      ? (pending.approvals[identity] ?? 0) + (pending.questions[identity] ?? 0)
      : 0;
  return {
    key: meta.correlationKey || meta.partId,
    title: meta.description?.trim() || subagentDisplayName(meta),
    runtimeKind: runtime.runtimeKind,
    runtimeProfileId: runtime.runtimeProfileId,
    status: meta.status,
    state: nativeState(meta.status, pendingCount),
    owner: runtime,
    pendingCount,
    durationMs: readSubagentDurationMs(meta),
    startedAtMs: meta.startedAtMs,
    target,
    targetKey: target
      ? JSON.stringify([
          identity,
          resolveRuntimeProfileId(target.runtimeKind, target.runtimeProfileId),
          scope?.kind,
          scope?.workspaceId,
          scope?.kind === "workflow" ? [scope.taskId, scope.role] : null,
        ])
      : null,
  };
}

/** The owner can be a side chat or another subagent whose content is no longer mounted. */
export function useLiveNativeRow(row: NativeRow): NativeRow {
  const messages = useAgentSessionField(row.owner, "messages");
  const { pendingApprovals, pendingQuestions } = useAgentSessionVisiblePendingInput(row.target);
  const current = useMemo(() => {
    const meta = messages?.items.findLast(
      ({ meta }) =>
        meta?.kind === "subagent" &&
        meta.externalSessionId?.trim() === row.target?.externalSessionId,
    )?.meta;
    if (meta?.kind !== "subagent") return row;
    const latest = nativeRow(meta, row.owner);
    return latest.targetKey === row.targetKey ? latest : row;
  }, [messages, row]);
  const pendingCount = pendingApprovals.length + pendingQuestions.length;
  return { ...current, pendingCount, state: nativeState(current.status, pendingCount) };
}

export function nativeRows(
  messages: readonly AgentChatMessage[] | undefined,
  parent: AgentSessionTranscriptTarget | null,
  pending?: SubagentPendingInputCounts,
): NativeRow[] {
  if (!messages || !parent) return [];
  return listSessionSubagents(messages)
    .reverse()
    .map(({ meta }) => nativeRow(meta, parent, pending));
}

export function ChildRuntimeIcon({
  runtime,
  showProfile = false,
  iconClassName = "size-3.5",
}: {
  runtime: ChildRuntime;
  showProfile?: boolean;
  iconClassName?: string;
}): ReactElement {
  const profiles = useHostRuntimeProfiles();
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

export const childState = {
  running: { label: "Running", dot: "bg-info-accent motion-safe:animate-pulse" },
  waiting_for_input: { label: "Waiting for input", dot: "bg-warning-accent" },
  failed: { label: "Failed", dot: "bg-destructive-accent" },
  done: { label: "Done", dot: "bg-success-accent" },
  idle: { label: "Idle", dot: "bg-muted-foreground" },
  archived: { label: "Archived", dot: "bg-muted-foreground" },
};

function childTime(row: SessionChildRow, now: number) {
  if ("sideChat" in row) return formatElapsedAgo(now - row.lastActivityAt);
  if (row.durationMs !== null) return formatAgentDuration(row.durationMs);
  if (
    row.startedAtMs !== undefined &&
    (row.state === "running" || row.state === "waiting_for_input")
  )
    return formatAgentDuration(now - row.startedAtMs);
  return null;
}

export function SessionChildRows({
  title,
  rows,
  onOpen,
  inDetails = false,
}: {
  title: string;
  rows: readonly SessionChildRow[];
  onOpen?: ((row: SessionChildRow) => void) | undefined;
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
  rows: readonly SessionChildRow[];
  onOpen: ((row: SessionChildRow) => void) | undefined;
  compact: boolean;
}): ReactElement {
  const now = useMinuteClock();
  return (
    <ul className={compact ? "space-y-0.5 px-1.5" : "space-y-1"}>
      {rows.map((row) => {
        const state = childState[row.state];
        const canOpen = onOpen !== undefined && (!("target" in row) || row.target !== null);
        return (
          <li key={"sideChat" in row ? row.sideChat.id : row.key}>
            <button
              type="button"
              disabled={!canOpen}
              onClick={() => onOpen?.(row)}
              className={cn(
                "flex w-full min-w-0 items-center gap-2 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default",
                compact ? "h-8 px-2.5" : "px-2 py-1.5",
                row.state === "waiting_for_input"
                  ? "bg-warning-surface enabled:hover:bg-warning-surface-hover"
                  : "enabled:hover:bg-accent",
              )}
            >
              {compact && <ChildStatusDot state={row.state} />}
              <ChildRuntimeIcon runtime={row} showProfile />
              <span className="min-w-0 flex-1">
                <span
                  title={row.title}
                  className="block truncate text-[13px] font-medium text-foreground"
                >
                  {row.title}
                </span>
                {!compact && (
                  <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className={cn("size-1.5 shrink-0 rounded-full", state.dot)} />
                    {state.label}
                    {row.pendingCount > 0 && <span>({row.pendingCount})</span>}
                  </span>
                )}
              </span>
              {compact && row.pendingCount > 0 && (
                <span className="shrink-0 text-[11px] font-medium tabular-nums text-warning-muted">
                  {row.pendingCount}{" "}
                  <span className="sr-only">
                    {row.pendingCount === 1 ? "pending request" : "pending requests"}
                  </span>
                </span>
              )}
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                {childTime(row, now)}
              </span>
              {canOpen && (
                <ChevronRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function ChildStatusDot({ state }: { state: SessionChildRow["state"] }): ReactElement {
  const { label, dot } = childState[state];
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
