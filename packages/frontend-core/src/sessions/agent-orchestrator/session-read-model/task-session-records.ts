import type { AgentSessionRecord, WorkspaceRef } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { agentSessionQueryKeys } from "../../../queries/agent-sessions";
import type { PersistedTaskSessionRecord } from "../support/persistence";
import type { LoadedWorkflowSessionRecords } from "./agent-session-workflow-records";

export type TaskSessionRecords = {
  workspaceId: string;
  taskIds: string[];
  records: PersistedTaskSessionRecord[];
};
export type TaskSessionRecordsByTaskId = Record<string, AgentSessionRecord[]>;

export const toLoadedWorkflowSessionRecords = (
  taskSessionRecords: TaskSessionRecords,
): LoadedWorkflowSessionRecords => ({
  workspaceId: taskSessionRecords.workspaceId,
  loadedTaskIds: new Set(taskSessionRecords.taskIds),
  records: taskSessionRecords.records,
});

export const toTaskSessionRecords = (
  taskIds: string[],
  recordsByTaskId: TaskSessionRecordsByTaskId,
  workspaceId: string,
): TaskSessionRecords => {
  const records: PersistedTaskSessionRecord[] = [];
  for (const taskId of taskIds) {
    for (const record of recordsByTaskId[taskId] ?? []) {
      records.push({ workspaceId, taskId, record });
    }
  }

  return { workspaceId, taskIds, records };
};

/** The cached records of every task, or null when one task has none. `taskIds` are normalized. */
export const readCachedTaskSessionRecords = (
  queryClient: QueryClient,
  scope: WorkspaceRef,
  taskIds: string[],
): TaskSessionRecords | null => {
  const recordsByTaskId: TaskSessionRecordsByTaskId = {};
  for (const taskId of taskIds) {
    // One read for each task: each session change reads every task of the workspace.
    const state = queryClient.getQueryState<AgentSessionRecord[]>(
      agentSessionQueryKeys.list(scope, taskId),
    );
    if (state?.status !== "success" || state.isInvalidated || state.data === undefined) {
      return null;
    }
    recordsByTaskId[taskId] = state.data;
  }
  return toTaskSessionRecords(taskIds, recordsByTaskId, scope.workspaceId);
};
