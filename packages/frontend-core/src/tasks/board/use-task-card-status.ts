import { workflowRoleLabel, type ResolvedTaskCard } from "@openducktor/workflows";
import { useRunnerIdentity } from "../../queries/runners";
import type { KanbanTaskSession } from "./kanban-task-activity";

export type TaskCardStatusProps = {
  task: ResolvedTaskCard;
  taskSessions: KanbanTaskSession[];
  autoCloseFailure: string | undefined;
};

// An unassigned card with no failure does not need a runner subscription.
export function hasTaskCardStatus({ task, taskSessions, autoCloseFailure }: TaskCardStatusProps) {
  return Boolean(
    task.runnerId ||
    task.pendingRunnerId ||
    autoCloseFailure ||
    taskSessions.some((session) => session.statusUnavailableReason),
  );
}

export function useTaskCardStatus({ task, taskSessions, autoCloseFailure }: TaskCardStatusProps) {
  const identity = useRunnerIdentity(task.runnerId ?? task.pendingRunnerId, task);
  // Several sessions can report the same connection failure.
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
  const label = identity ? `Show task issues for ${identity.label}` : "Show task issues";
  return { identity, issues, label };
}
