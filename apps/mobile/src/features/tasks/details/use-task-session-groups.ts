import type { AgentSessionRecord, WorkspaceRef } from "@openducktor/contracts";
import { useAgentSessionLists } from "@openducktor/frontend-core/queries/use-agent-session-lists";
import { useAgentSessionSummaries } from "@openducktor/frontend-core/sessions/session-store-hooks";
import type { ResolvedTaskCard } from "@openducktor/workflows";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { groupTaskSessions } from "./task-sessions-model";

const EMPTY_RECORDS: readonly AgentSessionRecord[] = [];
const NO_TASK_IDS: string[] = [];

/**
 * The sessions of a task, from its session history and the live session store, grouped by
 * Workflow Role, with the saved records and the state of the history read. The caller owns the
 * task and its workflow. A null task reads nothing.
 */
export function useTaskSessionGroups(scope: WorkspaceRef, task: ResolvedTaskCard | null) {
  const taskId = task?.id ?? null;
  const summaries = useAgentSessionSummaries();
  const queryClient = useQueryClient();
  const taskIds = useMemo(() => (taskId ? [taskId] : NO_TASK_IDS), [taskId]);
  const history = useAgentSessionLists({
    ...scope,
    taskIds,
    enabled: taskId !== null,
    queryClient,
  });
  const saved = (taskId !== null && history.data[taskId]) || EMPTY_RECORDS;
  const groups = useMemo(
    () => (task ? groupTaskSessions(task, saved, summaries, scope.workspaceId) : []),
    [saved, summaries, task, scope.workspaceId],
  );
  return {
    groups,
    summaries,
    /** Undefined until the first read ends, so that a missing session is a fact. */
    records: saved.length > 0 || history.loadedTaskIds.length > 0 ? saved : undefined,
    isLoadingHistory: task !== null && history.isPending,
    historyError: history.error,
  };
}
