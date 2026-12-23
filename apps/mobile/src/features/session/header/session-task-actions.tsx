import type { WorkspaceRecord } from "@openducktor/contracts";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type TaskActions, useTaskActions } from "@/features/workflow/use-task-actions";

/** One run of a task action. Each run is a new object. */
type TaskActionRequest = { run: (actions: TaskActions) => void };

/**
 * The workflow actions of the task of a session. They hold many subscriptions and their
 * confirmations, and a session opens faster without them, so they mount with the first action.
 */
export const useSessionTaskActions = (workspace: WorkspaceRecord, task: TaskCard | null) => {
  const [request, setRequest] = useState<TaskActionRequest | null>(null);
  const runTaskAction = useCallback((run: TaskActionRequest["run"]) => setRequest({ run }), []);
  return {
    runTaskAction,
    confirmations: request ? (
      <SessionTaskActions workspace={workspace} task={task} request={request} />
    ) : null,
  };
};

function SessionTaskActions({
  workspace,
  task,
  request,
}: {
  workspace: WorkspaceRecord;
  task: TaskCard | null;
  request: TaskActionRequest;
}): ReactElement {
  const tasks = useMemo(() => (task ? [task] : []), [task]);
  const actions = useTaskActions({ workspace, tasks });
  const handled = useRef<TaskActionRequest | null>(null);
  useEffect(() => {
    if (handled.current === request) return;
    handled.current = request;
    request.run(actions);
  }, [actions, request]);
  return actions.confirmations;
}
