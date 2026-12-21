import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import { isSubagentWaitingForInput, subagentDisplayName } from "./subagent-activity";

/** The name of a subagent in a list: its task, else its agent name, else "Subagent". */
export const subagentTitle = (meta: Pick<SubagentMeta, "description" | "agent">): string =>
  meta.description?.trim() || subagentDisplayName(meta);

export type SubagentRowState =
  | "running"
  | "waiting_for_input"
  | "done"
  | "failed"
  | "cancelled"
  | "unknown";

/** The list state of a subagent. `unknown` marks an OpenDucktor subagent run that is not confirmed. */
export function subagentRowState(meta: SubagentMeta, pendingCount: number): SubagentRowState {
  if (meta.managed) {
    const status = meta.managed.run?.status;
    if (!status || status === "delivery_unknown" || status === "unconfirmed") return "unknown";
    if (status === "cancelled") return "cancelled";
  }
  return subagentStatusRowState(meta.status, isSubagentWaitingForInput(meta, pendingCount));
}

export function subagentStatusRowState(
  status: SubagentMeta["status"],
  waiting: boolean,
): SubagentRowState {
  if (waiting) return "waiting_for_input";
  if (status === "error") return "failed";
  return status === "running" || status === "pending" ? "running" : "done";
}

/** A running or waiting subagent. Its row shows the live time since its start. */
export const isActiveSubagentRowState = (state: SubagentRowState): boolean =>
  state === "running" || state === "waiting_for_input";

const directGroup = (state: SubagentRowState): number => {
  if (state === "waiting_for_input") return 0;
  return state === "running" ? 1 : 2;
};

const startOf = (startedAtMs: number | undefined): number =>
  startedAtMs ?? Number.NEGATIVE_INFINITY;

/**
 * The order of the direct subagents of a session: waiting for input, then running, then all
 * others. In each group, the newest start comes first. The sort is stable, so rows without a start
 * keep their given order at the end of their group.
 */
export function sortDirectSubagentRows<
  Row extends { state: SubagentRowState; startedAtMs?: number | undefined },
>(rows: readonly Row[]): Row[] {
  return rows.toSorted(
    (left, right) =>
      directGroup(left.state) - directGroup(right.state) ||
      compareNewestStart(left.startedAtMs, right.startedAtMs),
  );
}

export const compareNewestStart = (left: number | undefined, right: number | undefined): number => {
  const a = startOf(left);
  const b = startOf(right);
  if (a === b) return 0;
  return a > b ? -1 : 1;
};
