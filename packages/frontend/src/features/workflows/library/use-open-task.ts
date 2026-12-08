import { useRequiredTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { useEffect, useRef } from "react";
import { useWorkspaceState } from "@/state";

/**
 * Opens the details sheet of a task on this page. The sheet shows tasks of the selected
 * repository, so a task of another repository selects that repository first. The page owns the
 * hook, so the task still opens when the dialog that asked for it closed before the switch ended.
 */
export const useOpenTask = () => {
  const { onOpenTaskDetails } = useRequiredTaskWorkflowActions();
  const { activeWorkspace, selectWorkspace } = useWorkspaceState();
  const pendingTask = useRef<{ workspaceId: string; taskId: string } | null>(null);
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  // The sheet of the new repository mounts in the commit of the switch, so it opens the task now.
  useEffect(() => {
    const pending = pendingTask.current;
    if (!pending || pending.workspaceId !== activeWorkspaceId) return;
    pendingTask.current = null;
    onOpenTaskDetails(pending.taskId);
  }, [activeWorkspaceId, onOpenTaskDetails]);
  return (workspaceId: string, taskId: string): void => {
    if (workspaceId === activeWorkspaceId) return onOpenTaskDetails(taskId);
    pendingTask.current = { workspaceId, taskId };
    // The selection shows its own error toast.
    selectWorkspace(workspaceId).catch(() => {
      pendingTask.current = null;
    });
  };
};
