import { useQuery } from "@tanstack/react-query";
import { useTaskWorkflowContextQuery } from "@openducktor/frontend-core/queries/task-workflow-context";
import { workspaceWorkflowQueryOptions } from "@openducktor/frontend-core/queries/workflows";
import { useSessionTarget } from "../session-target";

export const useToolTaskWorkflow = (taskId: string | null) => {
  const { workspace: owner, identity } = useSessionTarget();
  const { workspaceId } = owner;
  const task = useTaskWorkflowContextQuery({ workspaceId }, taskId ?? "", taskId !== null);
  const workspace = useQuery({
    ...workspaceWorkflowQueryOptions({ workspaceId }, identity.runnerId),
    enabled: taskId !== null,
  });
  return {
    task: task.data,
    board: workspace.data?.context.board,
    error: task.error?.message ?? workspace.error?.message,
  };
};
