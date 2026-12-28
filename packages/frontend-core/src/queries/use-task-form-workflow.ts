import { parseRepositoryWorkflowId, type WorkspaceRef } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import type { CatalogWorkflow, ResolvedTaskCard } from "@openducktor/workflows";
import { optionalWorkspaceWorkflowQueryOptions, type WorkspaceWorkflows } from "./workflows";

const NO_WORKFLOWS: readonly CatalogWorkflow[] = [];

/** The workflows of the task form from the workspace read, without the read state. */
type FormWorkflows = {
  readonly taskWorkflow: CatalogWorkflow | undefined;
  readonly workflowChoices: readonly CatalogWorkflow[];
  readonly defaultWorkflow: CatalogWorkflow | undefined;
  readonly selectionError: string | null;
};

/**
 * The workflow of a new task: the selected one among the enabled workflows, or the default one
 * without a selection. A picked workflow that the workspace no longer enables is no choice: the
 * form asks for another one, and never creates the task with the default workflow instead.
 */
const newTaskWorkflows = (
  workspace: WorkspaceWorkflows | undefined,
  selectedWorkflowId: string | null,
): FormWorkflows => {
  const workflowChoices = workspace?.newTaskWorkflows ?? NO_WORKFLOWS;
  const taskWorkflow =
    selectedWorkflowId === null
      ? workspace?.newTaskWorkflow
      : workflowChoices.find(({ reference }) => reference.id === selectedWorkflowId);
  const unavailable = workspace !== undefined && selectedWorkflowId !== null && !taskWorkflow;
  return {
    taskWorkflow,
    workflowChoices,
    defaultWorkflow: workspace?.newTaskWorkflow,
    selectionError: unavailable
      ? `Workflow "${selectedWorkflowId}" is no longer enabled in this workspace. Pick another workflow.`
      : null,
  };
};

function workflowOrigin(
  chosen: CatalogWorkflow | undefined,
  workspace: WorkspaceWorkflows | undefined,
  selectedWorkflowId: string | null,
  runnerId: string | undefined,
  fetching: boolean,
) {
  const repository = chosen?.origin?.kind === "repository";
  const source = repository
    ? workspace?.context.repositorySources?.[chosen.reference.id]
    : undefined;
  const needsSource =
    repository || (selectedWorkflowId && parseRepositoryWorkflowId(selectedWorkflowId));
  return {
    source,
    issues: runnerId ? workspace?.context.repositoryIssues : undefined,
    error:
      needsSource && (!runnerId || source?.runnerId !== runnerId)
        ? "Choose the trusted runner that supplies this repository workflow."
        : runnerId && fetching
          ? "Reading workflows from this runner…"
          : null,
  };
}

/**
 * Editing uses the workflow of the task. Creation uses the workflow that the form selected among
 * the enabled workflows of the workspace, or the default workflow when the form selected none.
 * A selected workflow that the workspace no longer enables gives `selectionError`.
 */
export function useTaskFormWorkflow(
  task: ResolvedTaskCard | null,
  scope: WorkspaceRef | null,
  open: boolean,
  selectedWorkflowId: string | null = null,
  runnerId?: string,
  runnerError?: string | null,
) {
  const workspace = useQuery({
    ...optionalWorkspaceWorkflowQueryOptions(scope, runnerId),
    enabled: open && task === null && scope !== null && !runnerError,
    // Workflow files of the repository change through Git without an event, so each open of the
    // form reads the choices again.
    staleTime: 0,
  });
  const workflows: FormWorkflows = task
    ? {
        taskWorkflow: task.taskWorkflow,
        workflowChoices: NO_WORKFLOWS,
        defaultWorkflow: undefined,
        selectionError: null,
      }
    : newTaskWorkflows(workspace.data, selectedWorkflowId);
  const origin = task
    ? null
    : workflowOrigin(
        workflows.taskWorkflow,
        workspace.data,
        selectedWorkflowId,
        runnerId,
        workspace.isFetching,
      );
  const error =
    runnerError ??
    (task ? null : workspace.error?.message) ??
    origin?.error ??
    (!scope ? "Select the task workspace before editing." : null);
  return {
    ...workflows,
    repositorySource: origin?.source,
    repositoryIssues: runnerError ? undefined : origin?.issues,
    error,
    pending: !error && !workflows.selectionError && !workflows.taskWorkflow,
    retry: async () => {
      if (!task && !runnerError) await workspace.refetch();
    },
  };
}
