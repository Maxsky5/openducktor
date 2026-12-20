import {
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { runStatus } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { createSubagentClock } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  isSubagentWaitingForInput,
  listSessionSubagents,
  subagentDisplayName,
  readSubagentDurationMs,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import {
  useAgentSessionField,
  useAgentSessionVisiblePendingInput,
} from "@openducktor/frontend-core/sessions/session-store-hooks";
import type { SubagentPendingInputCounts } from "@openducktor/frontend-core/sessions/transcript/subagent-pending-input-counts";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { createContext, useMemo } from "react";

export type ChildRuntime = {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
};
export type NativeRow = ChildRuntime & {
  key: string;
  title: string;
  state: "running" | "waiting_for_input" | "done" | "failed" | "unknown" | "cancelled";
  statusLabel?: string;
  pendingCount: number;
  durationMs: number | null;
  startedAtMs?: number | undefined;
  owner: AgentSessionTranscriptTarget;
  target: AgentSessionTranscriptTarget | null;
  status: SubagentMeta["status"];
  targetKey: string | null;
};
export const OpenSubagentContext = createContext<((row: NativeRow) => void) | null>(null);
export const subagentClock = createSubagentClock(documentVisibility);
export type SessionChildRow = SideChatRow | NativeRow;

function nativeState(status: SubagentMeta["status"], waiting: boolean): NativeRow["state"] {
  if (waiting) return "waiting_for_input";
  if (status === "error") return "failed";
  return status === "running" || status === "pending" ? "running" : "done";
}

function listState(meta: SubagentMeta, pendingCount: number): NativeRow["state"] {
  if (meta.managed) {
    const status = meta.managed.run?.status;
    if (!status || status === "delivery_unknown" || status === "unconfirmed") return "unknown";
    if (status === "cancelled") return "cancelled";
  }
  return nativeState(meta.status, isSubagentWaitingForInput(meta, pendingCount));
}

export function nativeRow(
  meta: SubagentMeta,
  parentSession: AgentSessionTranscriptTarget,
  pending?: SubagentPendingInputCounts,
): NativeRow {
  const target = toSubagentTranscriptTarget({ ...meta, parentSession });
  const owner = meta.sourceSession ?? parentSession;
  const runtime = meta.managed?.run?.model ?? owner;
  const scope = target?.sessionScope;
  const identity = target && agentSessionIdentityKey(target);
  const pendingCount =
    meta.managed?.run?.pendingInput.length ??
    (identity && pending
      ? (pending.approvals[identity] ?? 0) + (pending.questions[identity] ?? 0)
      : 0);
  return {
    key: meta.correlationKey || meta.partId,
    title: meta.description?.trim() || subagentDisplayName(meta),
    runtimeKind: runtime.runtimeKind,
    runtimeProfileId: runtime.runtimeProfileId,
    status: meta.status,
    state: listState(meta, pendingCount),
    ...(meta.managed && { statusLabel: runStatus(meta.managed.run) }),
    owner,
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
  if (current.statusLabel) return current;
  const pendingCount = pendingApprovals.length + pendingQuestions.length;
  return { ...current, pendingCount, state: nativeState(current.status, pendingCount > 0) };
}

const EMPTY_NATIVE_ROWS: NativeRow[] = [];

type CachedNativeRows = {
  metas: readonly SubagentMeta[];
  approvals: Record<string, number> | undefined;
  questions: Record<string, number> | undefined;
  rows: NativeRow[];
};

const cachedNativeRowsByParent = new WeakMap<AgentSessionTranscriptTarget, CachedNativeRows>();

const haveSameSubagentMetas = (
  left: readonly SubagentMeta[],
  right: readonly SubagentMeta[],
): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

export function nativeRows(
  messages: readonly AgentChatMessage[] | undefined,
  parent: AgentSessionTranscriptTarget | null,
  pending?: SubagentPendingInputCounts,
): NativeRow[] {
  if (!messages || !parent) return EMPTY_NATIVE_ROWS;
  const subagents = listSessionSubagents(messages);
  if (subagents.length === 0) return EMPTY_NATIVE_ROWS;
  const metas = subagents.map(({ meta }) => meta);
  const cached = cachedNativeRowsByParent.get(parent);
  if (
    cached &&
    cached.approvals === pending?.approvals &&
    cached.questions === pending?.questions &&
    haveSameSubagentMetas(cached.metas, metas)
  ) {
    return cached.rows;
  }
  const rows: NativeRow[] = [];
  for (let index = metas.length - 1; index >= 0; index -= 1) {
    rows.push(nativeRow(metas[index]!, parent, pending));
  }
  cachedNativeRowsByParent.set(parent, {
    metas,
    approvals: pending?.approvals,
    questions: pending?.questions,
    rows,
  });
  return rows;
}

export const childState = {
  running: { label: "Running", dot: "bg-info-accent motion-safe:animate-pulse" },
  waiting_for_input: { label: "Waiting for input", dot: "bg-warning-accent" },
  failed: { label: "Failed", dot: "bg-destructive-accent" },
  done: { label: "Done", dot: "bg-success-accent" },
  unknown: { label: "Unconfirmed", dot: "bg-warning-accent" },
  cancelled: { label: "Cancelled", dot: "bg-muted-foreground" },
  idle: { label: "Idle", dot: "bg-muted-foreground" },
  archived: { label: "Archived", dot: "bg-muted-foreground" },
};
