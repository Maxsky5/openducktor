import type { TaskEventStatusChange } from "@openducktor/contracts";
import type { TaskStatusMetadata } from "../../ports/task-status-changes";

/** Names the task mutation that published a task event or committed a status change. */
export type TaskMutationOperation =
  | "create-artifact"
  | "rename-artifact"
  | "replace-artifact"
  | "delete-artifact"
  | "task-placement"
  | "agent-session-create"
  | "agent-session-delete"
  | "agent-session-update-model"
  | "apply-task-event"
  | "close-task"
  | "complete-direct-merge"
  | "create-task"
  | "delete-task"
  | "detect-pull-request"
  | "direct-merge"
  | "link-merged-pull-request"
  | "link-pull-request"
  | "move-task-workflow"
  | "repo-pull-request-sync"
  | "reset-task"
  | "save-workflow-artifact"
  | "unlink-pull-request"
  | "update-task"
  | "upsert-pull-request";

/** One status change that a task mutation committed. */
export type CommittedTaskStatusChange = {
  /** The workspace of the change, which is also the mutation gate key of the mutation. */
  workspaceId: string;
  operation: TaskMutationOperation;
  statusChange: TaskEventStatusChange;
  /** The Autopilot signal of the workflow outcome behind the change. */
  signal?: string;
} & TaskStatusMetadata;

/**
 * Receives each status change when it commits, in commit order, while the mutation holds its
 * workspace mutation gate. It must not fail, block, or wait.
 */
export type CommittedTaskStatusChangeObserver = (change: CommittedTaskStatusChange) => void;
