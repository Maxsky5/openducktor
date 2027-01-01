import {
  resolveRuntimeProfileId,
  type RunnerId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { runStatus } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { createSubagentClock } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  listSessionSubagents,
  readSubagentDurationMs,
  subagentMessagesOf,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import {
  sortDirectSubagentRows,
  subagentPendingCount,
  subagentRowState,
  subagentStatusRowState,
  subagentTitle,
  type SubagentRowState,
} from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { useAgentSessionVisiblePendingInput } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import type { SubagentPendingInputCounts } from "@openducktor/frontend-core/sessions/transcript/subagent-pending-input-counts";
import type {
  AgentChatMessage,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import { createContext, useCallback, useMemo } from "react";

export type ChildRuntime = {
  runnerId: RunnerId;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
};
export type NativeRow = ChildRuntime & {
  key: string;
  title: string;
  state: SubagentRowState;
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

/** The row of a subagent. `pendingOf` counts the pending requests of its session, by identity key. */
export function nativeRow(
  meta: SubagentMeta,
  parentSession: AgentSessionTranscriptTarget,
  pendingOf: (sessionKey: string) => number = () => 0,
): NativeRow {
  const target = toSubagentTranscriptTarget({ ...meta, parentSession });
  const identity = target && agentSessionIdentityKey(target);
  const pendingCount = subagentPendingCount(meta, identity ? pendingOf(identity) : 0);
  const owner = meta.sourceSession ?? parentSession;
  const runtime = meta.managed?.run?.model ?? owner;
  const scope = target?.sessionScope;
  return {
    key: meta.correlationKey || meta.partId,
    title: subagentTitle(meta),
    runnerId: owner.runnerId,
    runtimeKind: runtime.runtimeKind,
    runtimeProfileId: runtime.runtimeProfileId,
    status: meta.status,
    state: subagentRowState(meta, pendingCount),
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

const latestSubagentMeta = (
  session: AgentSessionState | null,
  externalSessionId: string | undefined,
): SubagentMeta | null => {
  if (!session || externalSessionId === undefined) return null;
  const meta = subagentMessagesOf(session.messages).findLast(
    ({ meta }) => meta?.kind === "subagent" && meta.externalSessionId?.trim() === externalSessionId,
  )?.meta;
  return meta?.kind === "subagent" ? meta : null;
};

/** The owner can be a side chat or another subagent whose content is no longer mounted. */
export function useLiveNativeRow(row: NativeRow): NativeRow {
  const childId = row.target?.externalSessionId;
  // Only the metadata of this subagent renders its tab again, not the text of its owner.
  const selectMeta = useCallback(
    (session: AgentSessionState | null) => latestSubagentMeta(session, childId),
    [childId],
  );
  const meta = useSessionSelector(row.owner, selectMeta);
  const { pendingApprovals, pendingQuestions } = useAgentSessionVisiblePendingInput(row.target);
  const current = useMemo(() => {
    if (!meta) return row;
    const latest = nativeRow(meta, row.owner);
    return latest.targetKey === row.targetKey ? latest : row;
  }, [meta, row]);
  if (current.statusLabel) return current;
  const pendingCount = pendingApprovals.length + pendingQuestions.length;
  return {
    ...current,
    pendingCount,
    state: subagentStatusRowState(current.status, pendingCount > 0),
  };
}

const EMPTY_NATIVE_ROWS: NativeRow[] = [];

type CachedNativeRows = {
  metas: readonly SubagentMeta[];
  approvals: Record<string, number> | undefined;
  questions: Record<string, number> | undefined;
  rows: NativeRow[];
};

const cachedNativeRowsByParent = new WeakMap<AgentSessionTranscriptTarget, CachedNativeRows>();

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
    sameItems(cached.metas, metas)
  ) {
    return cached.rows;
  }
  const pendingOf = (key: string) =>
    (pending?.approvals[key] ?? 0) + (pending?.questions[key] ?? 0);
  // The newest subagent comes first among equal rows, such as rows without a start.
  const rows = sortDirectSubagentRows(
    metas.toReversed().map((meta) => nativeRow(meta, parent, pendingOf)),
  );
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
