import type { QueueWrite } from "../../../ports/session-message-queue-store-port";
import type { GlobalGitConfig, TaskCard } from "@openducktor/contracts";
import type { TaskIdInput } from "../task-inputs";
import { availableTaskActions, type TaskWorkflow } from "@openducktor/workflows";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { SettingsConfigError, SettingsConfigPort } from "../../../ports/settings-config-port";
import type {
  DecideTaskTransition,
  TaskRecord,
  TaskStorePort,
} from "../../../ports/task-repository-ports";
import { blockUnpublishedDirectMerge } from "./direct-merge-block";

/**
 * Commits the transition of a workflow event. Every workflow event commits here, so a local direct
 * merge that waits for its publication blocks each of them.
 */
export const commitWorkflowEvent = <E>(
  taskStore: Pick<TaskStorePort, "getTaskDelivery" | "transitionTask">,
  input: TaskIdInput,
  decide: DecideTaskTransition<E>,
  enqueueMessage?: QueueWrite,
) =>
  Effect.gen(function* () {
    const { directMerge } = yield* taskStore.getTaskDelivery(input);
    return yield* taskStore.transitionTask({
      workspaceId: input.workspaceId,
      taskId: input.taskId,
      ...(enqueueMessage && { enqueueMessage }),
      decide: blockUnpublishedDirectMerge(directMerge, input.workspaceId, decide),
    });
  });

export const enrichTasks = (
  taskWorkflows: TaskWorkflowResolver,
  tasks: readonly TaskRecord[],
): TaskCard[] => tasks.map((task) => enrichTask(taskWorkflows.forTask(task), task));
export const enrichTask = (workflow: TaskWorkflow, task: TaskRecord): TaskCard => {
  const projection = workflow.project(task);
  const { workflowId: _workflowId, workflowVersion: _workflowVersion, ...data } = task;
  return {
    ...data,
    ...projection,
    availableActions: availableTaskActions(workflow, task, projection.availableActions),
  };
};
export const loadDefaultMergeMethod = (
  settingsConfig: SettingsConfigPort,
): Effect.Effect<
  GlobalGitConfig["defaultMergeMethod"],
  SettingsConfigError | HostValidationError
> => loadGlobalGitConfig(settingsConfig).pipe(Effect.map((git) => git.defaultMergeMethod));
/** The global setting that a task close follows when the task has no override. */
export const loadRemoveWorktreeOnClose = (
  settingsConfig: SettingsConfigPort,
): Effect.Effect<boolean, SettingsConfigError | HostValidationError> =>
  loadGlobalGitConfig(settingsConfig).pipe(Effect.map((git) => git.removeWorktreeOnClose));
const loadGlobalGitConfig = (
  settingsConfig: SettingsConfigPort,
): Effect.Effect<GlobalGitConfig, SettingsConfigError | HostValidationError> =>
  // The Git settings belong to the server, so the read needs no runner operation.
  settingsConfig.readGlobalConfig().pipe(Effect.map((config) => config.git));
