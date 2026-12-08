import { useTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { toast } from "sonner";

const publishedToastId = (workflowId: string): string => `workflow-published:${workflowId}`;

/** Closes the toast of a publication, whose Create a task cannot use a deleted workflow. */
export const dismissPublishedToast = (workflowId: string): void => {
  toast.dismiss(publishedToastId(workflowId));
};

/**
 * The error toast of problems that stopped a publication, with a way to the editor when
 * `openWorkflow` is given.
 */
export const toastPublishProblems = (openWorkflow?: () => void): void => {
  toast.error(
    "The workflow has problems to fix. Nothing was published.",
    openWorkflow ? { action: { label: "Open the workflow", onClick: openWorkflow } } : undefined,
  );
};

/**
 * The success toast of a new version. It offers a new task with the workflow when the selected
 * repository can use it.
 */
export const usePublishedToast = () => {
  const workflowActions = useTaskWorkflowActions();
  return (workflowId: string, version: number, usable: boolean): void => {
    const message = `Published version ${version}.`;
    const id = publishedToastId(workflowId);
    if (!usable || !workflowActions) {
      toast.success(message, { id });
      return;
    }
    toast.success(message, {
      id,
      description: "New tasks can use it now.",
      duration: 10_000,
      action: {
        label: "Create a task",
        onClick: () => workflowActions.onCreateTask({ workflowId }),
      },
    });
  };
};
