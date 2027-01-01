import { canResendSubagentResult } from "@openducktor/core";
import { managedDetail, runOutcome, runStatus } from "./subagent-run-details";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import type { AgentChatMessage, SessionMessagesState } from "../../types/agent-orchestrator";
import { areDifferentSubagentCalls } from "../agent-orchestrator/support/subagent-messages";

/** The status labels of a Subagent. Both clients show the same words. */
const SUBAGENT_STATUS_LABELS = {
  pending: "Queued",
  running: "Running",
  completed: "Completed",
  cancelled: "Cancelled",
  error: "Failed",
} as const satisfies Record<SubagentMeta["status"], string>;

const SUBAGENT_WAITING_FOR_INPUT_LABEL = "Waiting for input";

/** The name of a Subagent, or "Subagent" when the runtime gives none. */
export const subagentDisplayName = (meta: Pick<SubagentMeta, "agent">): string =>
  meta.agent?.trim() || "Subagent";

export const readSubagentSummary = (meta: SubagentMeta): string | null => {
  return meta.description?.trim() || meta.prompt?.trim() || null;
};

export const readSubagentError = (meta: SubagentMeta): string | undefined => {
  return meta.status === "error" ? meta.error?.trim() : undefined;
};

/** A running Subagent with a session and pending requests waits for the user. */
export const isSubagentWaitingForInput = (
  meta: SubagentMeta,
  pendingRequestCount: number,
): boolean => {
  if (meta.managed) return meta.managed.run?.pendingInput.some((item) => item.blocking) ?? false;
  return Boolean(
    meta.externalSessionId &&
    (meta.status === "pending" || meta.status === "running") &&
    pendingRequestCount > 0,
  );
};

export function subagentActivity(meta: SubagentMeta, pendingCount: number) {
  const waiting = isSubagentWaitingForInput(meta, pendingCount);
  const label = meta.managed
    ? runStatus(meta.managed.run)
    : waiting
      ? SUBAGENT_WAITING_FOR_INPUT_LABEL
      : SUBAGENT_STATUS_LABELS[meta.status];
  return { waiting, label };
}

export const subagentCardDetail = (meta: SubagentMeta, pendingCount: number): string => {
  if (meta.managed) {
    const { run, controls } = meta.managed;
    // The delivery control already names an unconfirmed or failed delivery.
    if (controls && run && canResendSubagentResult(run)) return runOutcome(run) ?? runStatus(run);
    return managedDetail(run);
  }
  if (isSubagentWaitingForInput(meta, pendingCount)) return SUBAGENT_WAITING_FOR_INPUT_LABEL;
  if (meta.status === "completed" && meta.responsePreview) return meta.responsePreview;
  return readSubagentError(meta) || SUBAGENT_STATUS_LABELS[meta.status];
};

/** The run time of a finished Subagent, or null while it runs or without timestamps. */
export const readSubagentDurationMs = (meta: SubagentMeta): number | null => {
  if (meta.status === "pending" || meta.status === "running") {
    return null;
  }
  if (meta.startedAtMs === undefined || meta.endedAtMs === undefined) {
    return null;
  }
  return Math.max(0, meta.endedAtMs - meta.startedAtMs);
};

/** One Subagent of a session, with its latest state. */
export type SessionSubagent = {
  /** The first correlation key of the Subagent. It stays the same across its updates. */
  key: string;
  meta: SubagentMeta;
};

/**
 * True when the earlier message holds the end of the run that the later one shows as active. After
 * a connection gap, the live store can miss an end that the history has.
 */
const endedBefore = (earlier: SubagentMeta | undefined, later: SubagentMeta): boolean =>
  (later.status === "pending" || later.status === "running") &&
  later.startedAtMs !== undefined &&
  earlier?.endedAtMs !== undefined &&
  later.startedAtMs <= earlier.endedAtMs;

/**
 * Lists the Subagents of a transcript in the order they started. A later message of the same
 * Subagent replaces its state but keeps its position, unless it shows a run that already ended. The
 * live messages and the history of a resumed Subagent can use different correlation keys, so its
 * session identifies it too, as in the session store.
 */
export const listSessionSubagents = (messages: readonly AgentChatMessage[]): SessionSubagent[] => {
  const byKey = new Map<string, SessionSubagent>();
  const lastOfSession = new Map<string, SessionSubagent>();
  for (const message of messages) {
    const meta = message.meta;
    if (meta?.kind !== "subagent") continue;
    if (meta.managed) {
      const key = "managed-session:" + meta.managed.subagentId;
      byKey.set(key, { key, meta });
      continue;
    }
    let key = meta.correlationKey || meta.partId;
    const sameSession = meta.externalSessionId && lastOfSession.get(meta.externalSessionId);
    if (!byKey.has(key) && sameSession && !areDifferentSubagentCalls(sameSession.meta, meta)) {
      key = sameSession.key;
    }
    if (endedBefore(byKey.get(key)?.meta, meta)) continue;
    const subagent = { key, meta };
    byKey.set(key, subagent);
    if (meta.externalSessionId) lastOfSession.set(meta.externalSessionId, subagent);
  }
  return Array.from(byKey.values());
};

const subagentMessages = new WeakMap<SessionMessagesState, readonly AgentChatMessage[]>();

/**
 * The subagent messages of a transcript. A transcript never changes in place, so all readers of one
 * version share one scan.
 */
export const subagentMessagesOf = (messages: SessionMessagesState): readonly AgentChatMessage[] => {
  let found = subagentMessages.get(messages);
  if (!found) {
    found = messages.items.filter((message) => message.meta?.kind === "subagent");
    subagentMessages.set(messages, found);
  }
  return found;
};
