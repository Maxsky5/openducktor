import type { AgentSessionLiveRef, SubagentRun } from "@openducktor/contracts";
import { hasActiveSubagentDelivery } from "@openducktor/core";
import { type Run, isTerminal } from "./subagent-runs";

/** What the subagents of a parent session still do for it. */
export type SubagentWork = {
  parent: AgentSessionLiveRef;
  subagent: AgentSessionLiveRef | undefined;
  /**
   * `working`: a result will start a new parent turn. `settled`: no result comes without the user.
   * `stopped`: the user stopped the parent.
   */
  state: "working" | "settled" | "stopped";
  /** Where the result of the changed subagent is. */
  delivery: SubagentRun["delivery"];
};

/** False when the run ended with its result read, or when it cannot go on without the user. */
export function willReportToParent(run: Run): boolean {
  const { view } = run;
  if (run.historical || view.deliveryProblem) return false;
  if (isTerminal(view)) return hasActiveSubagentDelivery(view);
  if (view.status === "unconfirmed" || view.status === "delivery_unknown" || run.paused)
    return false;
  if (view.pendingInput.some((input) => input.blocking && !input.parentCanAnswer)) return false;
  // Its turn ended, so only the results of its own subagents can move it on.
  const unread = [...run.dependencies].filter(
    ({ view: { delivery } }) => delivery !== "delivered" && delivery !== "suppressed",
  );
  return !!run.tracker || !unread.length || unread.some(willReportToParent);
}
