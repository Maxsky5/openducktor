import { isSubagentActive } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import { managedDetail } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  subagentActivity,
  readSubagentDurationMs,
  readSubagentError,
  readSubagentSummary,
  subagentDisplayName,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import {
  isActiveSubagentRowState,
  subagentTitle,
} from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import type {
  SubagentTreeCounts,
  SubagentTreeRow,
} from "@openducktor/frontend-core/sessions/session-view/subagent-tree";
import type { SubagentRootStatus } from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import type { ParentSessionRuntimeContext } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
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

/** One row of the Subagents sheet: a subagent of the tree, at its level. */
export type SubagentRow = SubagentView & {
  key: string;
  title: string;
  /** 0 for a subagent of the session, 1 for its subagents, and so on. */
  depth: number;
  runtime: ParentSessionRuntimeContext;
  startedAtMs?: number | undefined;
};

type SubagentTreeItem = Extract<SubagentTreeRow, { kind: "subagent" }>;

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
    active: waiting || isSubagentActive(meta),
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

const rowViews = new WeakMap<SubagentTreeItem, SubagentRow>();

/** The row of a subagent of the tree. The title is its task, else its agent name. */
export const subagentTreeRow = (item: SubagentTreeItem): SubagentRow => {
  const cached = rowViews.get(item);
  if (cached) return cached;
  const { meta, parent, target, pendingCount } = item;
  const view = describeSubagent(meta, target, pendingCount);
  const title = subagentTitle(meta);
  if (meta.managed) {
    const detail = managedDetail(meta.managed.run);
    view.summary = view.error || detail === view.statusLabel ? null : detail;
  }
  if (view.summary === title) view.summary = null;
  const row: SubagentRow = {
    ...view,
    active: isActiveSubagentRowState(item.state),
    key: item.key,
    title,
    depth: item.depth,
    runtime: {
      ...(meta.sourceSession ?? parent),
      ...(meta.managed?.run && {
        runtimeKind: meta.managed.run.model.runtimeKind,
        runtimeProfileId: meta.managed.run.model.runtimeProfileId,
      }),
    },
    startedAtMs: meta.startedAtMs,
  };
  rowViews.set(item, row);
  return row;
};

/** Deeper levels keep the indent of this level. */
const MAX_INDENT_LEVEL = 3;

/** The indent level of a row: its depth, up to 3. */
export const subagentIndentLevel = (depth: number): number =>
  Math.min(Math.max(depth, 0), MAX_INDENT_LEVEL);

/** The spoken label of a row: its name, level, status, task, pending input, and duration. */
export const subagentRowLabel = (
  row: SubagentRow,
  profileLabel: string | null,
  durationLabel: string | null,
): string =>
  [
    row.title,
    `level ${row.depth + 1}`,
    row.statusLabel,
    row.mode,
    row.summary,
    row.error,
    profileLabel,
    row.pendingInputCount ? `${row.pendingInputCount} pending` : null,
    durationLabel,
  ]
    .filter(Boolean)
    .join(", ");

const subagentCounts = (counts: SubagentTreeCounts) => [
  counts.total,
  counts.running + counts.waiting_for_input,
  counts.waiting_for_input,
];

/** The spoken summary of the Subagents list: the count, the active ones, and those that wait. */
export const subagentsSummaryLabel = (tree: SubagentTreeCounts): string => {
  const [count, active, waiting] = subagentCounts(tree);
  return [
    `Subagents, ${count}`,
    active ? `${active} active` : null,
    waiting ? `${waiting} waiting for input` : null,
  ]
    .filter(Boolean)
    .join(", ");
};

/** The detail of the Subagents menu item, such as "3 · 1 waiting for input". */
const subagentsMenuDetail = (tree: SubagentTreeCounts): string => {
  const [count, active, waiting] = subagentCounts(tree);
  return [
    String(count),
    waiting ? `${waiting} waiting for input` : null,
    active ? `${active} active` : null,
  ]
    .filter(Boolean)
    .join(" · ");
};

/**
 * The detail of the Subagents menu item, or null when the session has no Subagents. The loaded
 * tree counts all levels. Before it loads, the item counts the direct Subagents.
 */
export const subagentsMenuItemDetail = ({
  directCount,
  tree,
}: {
  directCount: number;
  tree: { counts: SubagentTreeCounts };
}): string | null => {
  if (tree.counts.total > 0) return subagentsMenuDetail(tree.counts);
  return directCount > 0 ? String(directCount) : null;
};

/** The history load of the root session, as the subagent tree reads it. */
export const subagentRootStatus = (
  historyLoadState: AgentSessionState["historyLoadState"] | undefined,
  failureSummary: string | undefined,
  retry: () => void,
): SubagentRootStatus => {
  if (historyLoadState === "failed") {
    return {
      kind: "failed",
      reason: failureSummary ?? "Could not load the session history.",
      retry,
    };
  }
  return { kind: historyLoadState === "loading" ? "loading" : "ready" };
};
