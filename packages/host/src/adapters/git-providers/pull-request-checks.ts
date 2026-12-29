import type {
  PullRequestReviewAggregateStatus,
  PullRequestReviewCheck,
} from "@openducktor/contracts";

/** The one status that stands for all checks of a pull request. */
export const aggregatePullRequestChecks = (
  checks: readonly PullRequestReviewCheck[],
): PullRequestReviewAggregateStatus => {
  if (checks.length === 0) return "unknown";
  if (
    checks.some((check) =>
      ["failure", "cancelled", "timed_out", "action_required"].includes(check.conclusion ?? ""),
    )
  )
    return "failure";
  if (checks.some((check) => check.status === "queued" || check.status === "in_progress"))
    return "pending";
  if (checks.some((check) => check.status === "unknown")) return "unknown";
  return "success";
};
