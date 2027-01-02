import { workflowRoleLabel, type ResolvedTaskCard } from "@openducktor/workflows";
import { type RunnerIdentity, useRunnerIdentity } from "../../queries/runners";
import type { KanbanTaskSession } from "./kanban-task-activity";

export type TaskCardStatusProps = {
  task: ResolvedTaskCard;
  taskSessions: KanbanTaskSession[];
  autoCloseFailure: string | undefined;
};

// A card with no issue does not need a runner subscription.
export const hasTaskCardIssues = ({ task, taskSessions, autoCloseFailure }: TaskCardStatusProps) =>
  Boolean(
    task.pendingRunnerId ||
    autoCloseFailure ||
    taskSessions.some((session) => session.statusUnavailableReason),
  );

/** The same for a card that also shows the state of its runner. */
export const hasTaskCardStatus = (props: TaskCardStatusProps) =>
  Boolean(props.task.runnerId) || hasTaskCardIssues(props);

export function useTaskCardStatus(props: TaskCardStatusProps) {
  const { task } = props;
  const identity = useRunnerIdentity(task.runnerId ?? task.pendingRunnerId, task);
  const label = identity ? `Show task issues for ${identity.label}` : "Show task issues";
  return { identity, issues: taskIssues(identity, props), label };
}

/**
 * The problems of the task itself. The connection of its runner is not one of them, except while
 * the start of the task depends on it.
 */
export const useTaskCardIssues = (props: TaskCardStatusProps) =>
  taskIssues(useRunnerIdentity(props.task.pendingRunnerId, props.task), props);

/** The heading of each issue by its detail. Several sessions can report the same failure. */
function taskIssues(
  identity: RunnerIdentity | undefined,
  { task, taskSessions, autoCloseFailure }: TaskCardStatusProps,
) {
  const issues = new Map<string, string>();
  if (identity?.problem)
    issues.set(identity.problem, identity.status === "online" ? "Task start" : "Runner connection");
  for (const session of taskSessions) {
    const reason = session.statusUnavailableReason;
    if (!reason || issues.has(reason)) continue;
    const role = workflowRoleLabel(task.taskWorkflow, session.role);
    issues.set(
      reason,
      session.activityState === "error" ? `${role} error` : `${role} status unavailable`,
    );
  }
  if (autoCloseFailure) issues.set(autoCloseFailure, "Automatic close failed");
  return issues;
}
