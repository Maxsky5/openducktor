import {
  resolveWorkflowAction,
  taskActionLabel,
  type ResolvedTaskCard,
  type TaskWorkflow,
  type TaskWorkflowAction,
} from "@openducktor/workflows";
import type { SessionTargetOptions } from "../board/session-target-resolution";
import type { TaskWorkflowContinuation } from "./task-workflow-continuation";

/** The client operation of a workflow action. Each client runs it with its own controls. */
export type TaskActionDestination =
  | { kind: "launch"; launchActionId: string }
  | { kind: "event"; eventId: string; launchActionIds: readonly string[] }
  | { kind: "details" }
  | { kind: "open_session"; role: string; options: SessionTargetOptions }
  | { kind: "no_session"; role: string }
  | { kind: "approve" }
  | { kind: "feedback"; eventId: string; continuation?: TaskWorkflowContinuation | undefined }
  /**
   * The confirmation of a worktree reset. Close Task and Reset Task are core task actions, so they
   * open their confirmations without a workflow action.
   */
  | { kind: "confirm"; eventId: string; continuation?: TaskWorkflowContinuation | undefined };

/** The sessions that a surface can open for a role. */
export type SessionOptionsOf = (role: string) => SessionTargetOptions | undefined;

/**
 * The client operation of a declared workflow action. An event with the `worktree.reset` effect
 * asks for confirmation first. An event whose following launch collects human feedback opens the
 * feedback form. An unavailable action fails with the fix.
 */
export const resolveTaskActionDestination = (
  task: ResolvedTaskCard,
  action: TaskWorkflowAction,
  sessionOptionsOf?: SessionOptionsOf,
): TaskActionDestination => {
  const role = task.taskWorkflow.viewActionRole(action);
  const options = role ? sessionOptionsOf?.(role) : undefined;
  const command = resolveWorkflowAction(task, action, options ? role : undefined);
  if (command.kind === "session") return { kind: "launch", launchActionId: command.launchActionId };
  if (command.kind === "view") {
    if (command.target === "session")
      return options
        ? { kind: "open_session", role: command.role, options }
        : { kind: "no_session", role: command.role };
    return { kind: "details" };
  }
  if (command.kind === "approval") return { kind: "approve" };
  const continuation: TaskWorkflowContinuation | undefined = command.launchActionIds.length
    ? { workflow: task.workflow, launchActionIds: command.launchActionIds }
    : undefined;
  if (command.effects.some(({ id }) => id === "worktree.reset"))
    return { kind: "confirm", eventId: command.eventId, continuation };
  if (command.collectsFeedback) return { kind: "feedback", eventId: command.eventId, continuation };
  return { kind: "event", eventId: command.eventId, launchActionIds: command.launchActionIds };
};

/**
 * True for an event action whose form collects human feedback before its host command. An event
 * that resets the worktree asks for confirmation instead.
 */
export const eventCollectsFeedback = (
  workflow: TaskWorkflow,
  actionId: TaskWorkflowAction,
): boolean => {
  const action = workflow.action(actionId);
  return (
    action.kind === "event" &&
    !workflow.worktreeReset(action.eventId) &&
    (action.launchActionIds ?? []).some(
      (id) => workflow.launchAction(id).context === "human_feedback",
    )
  );
};

/**
 * The available event action that resets the task worktree, with its event and label, or null when
 * the task offers no such action.
 */
export const availableWorktreeResetAction = (
  task: ResolvedTaskCard,
): { eventId: string; label: string } | null => {
  for (const id of task.availableActions) {
    const action = task.taskWorkflow.action(id);
    if (action.kind === "event" && task.taskWorkflow.worktreeReset(action.eventId))
      return { eventId: action.eventId, label: taskActionLabel(id, task) };
  }
  return null;
};

/** Whether the action sends a host command, so its control shows pending feedback. */
export const taskActionSendsCommand = (
  task: ResolvedTaskCard,
  action: TaskWorkflowAction,
): boolean => task.taskWorkflow.action(action).kind !== "view";
