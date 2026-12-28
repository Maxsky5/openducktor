import { parseRepositoryWorkflowId, type WorkspaceRef } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import type { CatalogWorkflow, ResolvedTaskCard } from "@openducktor/workflows";
import { optionalWorkspaceWorkflowQueryOptions, type WorkspaceWorkflows } from "./workflows";

const NO_WORKFLOWS: readonly CatalogWorkflow[] = [];

/** The checkout that supplies the repository workflows of a new task. */
export type TaskWorkflowSource = {
  /** The checkout that the user chose, or the only checkout of the workspace. */
  readonly runnerId: string | null;
  /** Why the checkout supplies no workflow now, or null. */
  readonly reason: string | null;
  /** The workspace read already has the workflows of an only checkout on the embedded runner. */
  readonly included: boolean;
};

/** The workflows of the task form, without the read state. */
type FormWorkflows = {
  readonly taskWorkflow: CatalogWorkflow | undefined;
  readonly workflowChoices: readonly CatalogWorkflow[];
  readonly defaultWorkflow: CatalogWorkflow | undefined;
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
  return {
    taskWorkflow:
      selectedWorkflowId === null
        ? workspace?.newTaskWorkflow
        : workflowChoices.find(({ reference }) => reference.id === selectedWorkflowId),
    workflowChoices,
    defaultWorkflow: workspace?.newTaskWorkflow,
  };
};

/** Why a new task cannot use the selected workflow, or null. A read in progress is no problem. */
const selectionProblem = (
  chosen: CatalogWorkflow | undefined,
  workspace: WorkspaceWorkflows | undefined,
  selectedWorkflowId: string | null,
  source: TaskWorkflowSource | null,
  checkout: { readonly isLoading: boolean; readonly error: Error | null },
): string | null => {
  if (!workspace || selectedWorkflowId === null) return null;
  const authoredId =
    chosen?.origin?.authoredWorkflowId ??
    parseRepositoryWorkflowId(selectedWorkflowId)?.authoredWorkflowId;
  if (!authoredId)
    return chosen
      ? null
      : `Workflow "${selectedWorkflowId}" is no longer enabled in this workspace. Pick another workflow.`;
  const { context } = workspace;
  if (
    source?.runnerId &&
    context.repositorySources?.[selectedWorkflowId]?.runnerId === source.runnerId
  )
    return source.reason;
  if (checkout.isLoading) return null;
  return (
    source?.reason ??
    checkout.error?.message ??
    context.repositoryIssues?.join(" ") ??
    `Repository workflow "${authoredId}" is not available. Pick another workflow.`
  );
};

/**
 * The server workflows of a new task, and those of a checkout that the workspace read does not
 * include. The server workflows stay available while the checkout loads or cannot supply its own.
 */
function useNewTaskWorkflowReads(
  scope: WorkspaceRef | null,
  creates: boolean,
  source: TaskWorkflowSource | null,
) {
  // Workflow files of the repository change through Git without an event, so each open of the form
  // reads the choices again.
  const workspace = useQuery({
    ...optionalWorkspaceWorkflowQueryOptions(scope),
    enabled: creates,
    staleTime: 0,
  });
  const checkoutId = source && !source.reason && !source.included ? source.runnerId : null;
  const checkout = useQuery({
    ...optionalWorkspaceWorkflowQueryOptions(checkoutId ? scope : null, checkoutId ?? undefined),
    enabled: creates && checkoutId !== null,
    staleTime: 0,
  });
  return { workspace, checkout, offered: checkout.data ?? workspace.data };
}

/**
 * Editing uses the workflow of the task. Creation uses the workflow that the form selected among
 * the enabled workflows of the workspace, or the default workflow when the form selected none.
 * A selected workflow that a new task cannot use gives `selectionError`. While `pending`, the form
 * shows its fields, and only the save waits.
 */
export function useTaskFormWorkflow(
  task: ResolvedTaskCard | null,
  scope: WorkspaceRef | null,
  open: boolean,
  selectedWorkflowId: string | null = null,
  source: TaskWorkflowSource | null = null,
) {
  const creates = open && task === null && scope !== null;
  const { workspace, checkout, offered } = useNewTaskWorkflowReads(scope, creates, source);
  const scopeError = scope ? null : "Select the task workspace before editing.";
  const checkoutRead = {
    error: checkout.error?.message ?? null,
    issues: checkout.data?.context.repositoryIssues?.join(" ") ?? null,
  };
  if (task)
    return {
      taskWorkflow: task.taskWorkflow,
      workflowChoices: NO_WORKFLOWS,
      defaultWorkflow: undefined,
      selectionError: null,
      repositorySource: undefined,
      checkout: checkoutRead,
      error: scopeError,
      pending: false,
    };
  const workflows = newTaskWorkflows(offered, selectedWorkflowId);
  const { taskWorkflow } = workflows;
  const error = workspace.error?.message ?? scopeError;
  const selectionError = selectionProblem(
    taskWorkflow,
    offered,
    selectedWorkflowId,
    source,
    checkout,
  );
  const repositorySource =
    taskWorkflow && offered?.context.repositorySources?.[taskWorkflow.reference.id];
  return {
    ...workflows,
    selectionError,
    repositorySource,
    /** The read of a checkout that the workspace read does not include. */
    checkout: checkoutRead,
    error,
    pending: !error && !selectionError && !taskWorkflow,
  };
}
