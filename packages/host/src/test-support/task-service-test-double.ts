import { Effect } from "effect";
import type { TaskServiceWithMutationProgress } from "../application/tasks/task-service";
import type { TaskCommandService } from "../interface/commands/task-command-handlers";

const unexpectedTaskServiceCall = (methodName: keyof TaskCommandService) => () =>
  Effect.die(new Error(`Unexpected task service call: ${methodName}`));

const createTaskServiceDefaults = () =>
  ({
    taskWorktreeRecoveryRequired: unexpectedTaskServiceCall("taskWorktreeRecoveryRequired"),
    getTaskWorktreeRestoreOptions: unexpectedTaskServiceCall("getTaskWorktreeRestoreOptions"),
    restoreTaskWorktree: unexpectedTaskServiceCall("restoreTaskWorktree"),
    listTaskArtifacts: unexpectedTaskServiceCall("listTaskArtifacts"),
    readTaskArtifact: unexpectedTaskServiceCall("readTaskArtifact"),
    createTaskArtifact: unexpectedTaskServiceCall("createTaskArtifact"),
    renameTaskArtifact: unexpectedTaskServiceCall("renameTaskArtifact"),
    replaceTaskArtifact: unexpectedTaskServiceCall("replaceTaskArtifact"),
    deleteTaskArtifact: unexpectedTaskServiceCall("deleteTaskArtifact"),
    agentSessionUpdateModel: unexpectedTaskServiceCall("agentSessionUpdateModel"),
    agentSessionUpsert: unexpectedTaskServiceCall("agentSessionUpsert"),
    agentSessionsList: unexpectedTaskServiceCall("agentSessionsList"),
    agentSessionsListForTasks: unexpectedTaskServiceCall("agentSessionsListForTasks"),
    closeTask: unexpectedTaskServiceCall("closeTask"),
    getTaskWorktreeCleanupImpact: unexpectedTaskServiceCall("getTaskWorktreeCleanupImpact"),
    getTaskWorktreeOwners: unexpectedTaskServiceCall("getTaskWorktreeOwners"),
    removeTaskWorktree: unexpectedTaskServiceCall("removeTaskWorktree"),
    completeDirectMerge: unexpectedTaskServiceCall("completeDirectMerge"),
    createTask: unexpectedTaskServiceCall("createTask"),
    deleteTask: unexpectedTaskServiceCall("deleteTask"),
    detectPullRequest: unexpectedTaskServiceCall("detectPullRequest"),
    directMerge: unexpectedTaskServiceCall("directMerge"),
    getApprovalContext: unexpectedTaskServiceCall("getApprovalContext"),
    findTask: unexpectedTaskServiceCall("findTask"),
    listTaskReferences: unexpectedTaskServiceCall("listTaskReferences"),
    getTaskMetadata: unexpectedTaskServiceCall("getTaskMetadata"),
    getTaskStopImpact: unexpectedTaskServiceCall("getTaskStopImpact"),
    linkMergedPullRequest: unexpectedTaskServiceCall("linkMergedPullRequest"),
    linkPullRequest: unexpectedTaskServiceCall("linkPullRequest"),
    listTasks: unexpectedTaskServiceCall("listTasks"),
    searchTasks: unexpectedTaskServiceCall("searchTasks"),
    listKanbanTasks: unexpectedTaskServiceCall("listKanbanTasks"),
    listTaskIds: unexpectedTaskServiceCall("listTaskIds"),
    repoPullRequestSync: unexpectedTaskServiceCall("repoPullRequestSync"),
    repoPullRequestSyncDetailed: unexpectedTaskServiceCall("repoPullRequestSyncDetailed"),
    resetTask: unexpectedTaskServiceCall("resetTask"),
    applyTaskEvent: unexpectedTaskServiceCall("applyTaskEvent"),
    applyStartEvent: unexpectedTaskServiceCall("applyStartEvent"),
    applyAgentEvent: unexpectedTaskServiceCall("applyAgentEvent"),
    unlinkPullRequest: unexpectedTaskServiceCall("unlinkPullRequest"),
    updateTask: unexpectedTaskServiceCall("updateTask"),
    workflowArtifactGet: unexpectedTaskServiceCall("workflowArtifactGet"),
    workflowArtifactSave: unexpectedTaskServiceCall("workflowArtifactSave"),
    upsertPullRequest: unexpectedTaskServiceCall("upsertPullRequest"),
  }) satisfies TaskCommandService & TaskServiceWithMutationProgress;

export const createTaskServiceTestDouble = (
  overrides: Partial<TaskCommandService>,
): TaskCommandService => ({ ...createTaskServiceDefaults(), ...overrides });

export const createTaskServiceWithMutationProgressTestDouble = (
  overrides: Partial<TaskServiceWithMutationProgress>,
): TaskServiceWithMutationProgress => ({
  ...createTaskServiceDefaults(),
  ...overrides,
});
