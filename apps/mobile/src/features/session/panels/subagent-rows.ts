import { managedDetail } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  subagentActivity,
  readSubagentDurationMs,
  readSubagentError,
  readSubagentSummary,
  type SessionSubagent,
  subagentDisplayName,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import {
  type ParentSessionRuntimeContext,
  toSubagentTranscriptTarget,
} from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";

/** The status tone of a Subagent. Waiting for input has its own amber, as on desktop. */
export type SubagentTone =
  | "pending"
  | "running"
  | "success"
  | "cancelled"
  | "destructive"
  | "warning";

/** One Subagent, as the transcript card and the Subagents panel show it. */
export type SubagentView = {
  name: string;
  statusLabel: string;
  tone: SubagentTone;
  /** The task that the parent gave the Subagent, or null. */
  summary: string | null;
  error: string | null;
  durationMs: number | null;
  pendingInputCount: number;
  /** True while the Subagent runs or waits for input. */
  active: boolean;
  mode: string | null;
  /** The Subagent session that a Read-only Session View opens, or null when it has none yet. */
  session: AgentSessionTranscriptTarget | null;
};

/** A Subagent in the Subagents panel, with its runtime correlation key. */
export type SubagentRow = SubagentView & {
  key: string;
  managed: boolean;
  runtime: ParentSessionRuntimeContext;
  startedAtMs?: number | undefined;
};

const STATUS_TONES = {
  pending: "pending",
  running: "running",
  completed: "success",
  cancelled: "cancelled",
  error: "destructive",
} satisfies Record<SubagentMeta["status"], SubagentTone>;

/**
 * One Subagent with its status, task, and pending input. `session` is its Subagent session, and
 * `pendingInputCount` counts the pending approvals and questions of that session.
 */
export const describeSubagent = (
  meta: SubagentMeta,
  session: AgentSessionTranscriptTarget | null,
  pendingInputCount: number,
): SubagentView => {
  const { waiting, label: statusLabel } = subagentActivity(meta, pendingInputCount);
  const name = subagentDisplayName(meta);
  const summary = readSubagentSummary(meta);
  return {
    name,
    statusLabel,
    tone: waiting ? "warning" : STATUS_TONES[meta.status],
    summary,
    error: readSubagentError(meta) ?? null,
    durationMs: readSubagentDurationMs(meta),
    pendingInputCount: meta.managed?.run?.pendingInput.length ?? pendingInputCount,
    active: waiting || meta.status === "running",
    mode: meta.executionMode ?? null,
    session,
  };
};

export const subagentCardLabel = (
  { summary, name, mode, statusLabel }: SubagentView,
  detail: string,
  runtime: string,
  duration: string | null,
  timeLabel: string,
): string =>
  [
    summary,
    summary !== name && name,
    runtime,
    mode,
    statusLabel,
    detail !== statusLabel && detail,
    duration,
    timeLabel,
  ]
    .filter(Boolean)
    .join(", ");

/**
 * The rows of the Subagents panel. `pendingBySessionKey` holds the pending approvals and
 * questions of each Subagent session, by session identity key.
 */
export const buildSubagentRows = (
  subagents: readonly SessionSubagent[],
  parentSession: ParentSessionRuntimeContext,
  pendingBySessionKey: Readonly<Record<string, number>>,
): SubagentRow[] =>
  subagents.map(({ key, meta }) => {
    const session = toSubagentTranscriptTarget({
      ...meta,
      parentSession,
    });
    const pending = session ? (pendingBySessionKey[agentSessionIdentityKey(session)] ?? 0) : 0;
    const view = describeSubagent(meta, session, pending);
    if (meta.managed) {
      const detail = managedDetail(meta.managed.run);
      view.summary = view.error || detail === view.statusLabel ? null : detail;
    }
    return {
      ...view,
      key,
      managed: Boolean(meta.managed),
      runtime: {
        ...(meta.sourceSession ?? parentSession),
        ...(meta.managed?.run && {
          runtimeKind: meta.managed.run.model.runtimeKind,
          runtimeProfileId: meta.managed.run.model.runtimeProfileId,
        }),
      },
      startedAtMs: meta.startedAtMs,
    };
  });

const subagentCounts = (rows: readonly SubagentView[]) => [
  rows.length,
  rows.filter((row) => row.active).length,
  rows.filter((row) => row.pendingInputCount > 0).length,
];

/** The spoken summary of the Subagents list: the count, the active ones, and those that wait. */
export const subagentsSummaryLabel = (rows: readonly SubagentView[]): string => {
  const [count, active, waiting] = subagentCounts(rows);
  return [
    `Subagents, ${count}`,
    active ? `${active} active` : null,
    waiting ? `${waiting} waiting for input` : null,
  ]
    .filter(Boolean)
    .join(", ");
};

/** The detail of the Subagents menu item, such as "3 · 1 waiting for input". */
export const subagentsMenuDetail = (rows: readonly SubagentView[]): string => {
  const [count, active, waiting] = subagentCounts(rows);
  return [
    String(count),
    waiting ? `${waiting} waiting for input` : null,
    active ? `${active} active` : null,
  ]
    .filter(Boolean)
    .join(" · ");
};
