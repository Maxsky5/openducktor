import type { RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import type {
  CatalogWorkflow,
  WorkflowIssueTypeId as IssueType,
  ResolvedTaskCard as TaskCard,
  TaskWorkflow,
} from "@openducktor/workflows";
import { type Dispatch, useCallback, useMemo, useState } from "react";
import { useTaskFormWorkflow } from "../../queries/use-task-form-workflow";
import { isRepositoryWorkflow } from "../presentation/workflow-version-label";
import { issueTypeChoices, issueTypeChoicesOf } from "./task-composer-options";
import type { ComposerStep, TaskWorkflowSummary } from "./task-composer-types";
import type { TaskCreateModalAction, TaskCreateModalState } from "./task-create-modal-state";
import { useTaskWorkflowCheckouts, type WorkflowCheckout } from "./use-task-workflow-checkouts";

const NO_WORKFLOWS: readonly CatalogWorkflow[] = [];

const WITH_WORKFLOW_STEP: readonly ComposerStep[] = ["type", "workflow", "details"];
const WITHOUT_WORKFLOW_STEP: readonly ComposerStep[] = ["type", "details"];

/** The workflows that take an issue type, in their order. None before a pick. */
const workflowsForIssueType = <Workflow extends TaskWorkflow>(
  workflows: readonly Workflow[],
  issueType: IssueType | null,
): readonly Workflow[] =>
  issueType === null ? [] : workflows.filter((workflow) => workflow.issueTypes.includes(issueType));

/**
 * The steps of the New task form, the one source of the stepper and of Back and Continue. The
 * workflow step shows while several offered workflows take the picked type, or while a checkout
 * that the user can choose adds one. Before a pick, it shows while this is true for any type.
 */
export const newTaskSteps = (
  offered: readonly TaskWorkflow[],
  /** The repository workflows of the checkouts that the user can choose. */
  addable: readonly TaskWorkflow[],
  issueType: IssueType | null,
): readonly ComposerStep[] => {
  const types =
    issueType === null
      ? issueTypeChoicesOf([...offered, ...addable]).map(({ value }) => value)
      : [issueType];
  return types.some(
    (type) =>
      workflowsForIssueType(offered, type).length > 1 ||
      workflowsForIssueType(addable, type).length > 0,
  )
    ? WITH_WORKFLOW_STEP
    : WITHOUT_WORKFLOW_STEP;
};

/** The steps that Back and Continue open, or null where the button does not show. */
export type AdjacentSteps = {
  readonly before: ComposerStep | null;
  readonly after: ComposerStep | null;
};

/** The steps before and after `step` in `steps`. Continue leaves a step only after its pick. */
export const adjacentSteps = (
  steps: readonly ComposerStep[],
  step: ComposerStep,
  picked: boolean,
): AdjacentSteps => {
  const index = steps.indexOf(step);
  return {
    before: steps[index - 1] ?? null,
    after: picked ? (steps[index + 1] ?? null) : null,
  };
};

/** `value` as it was when `key` last changed. */
const useHeld = <Value>(value: Value, key: string): Value => {
  const [held, setHeld] = useState({ key, value });
  if (held.key === key) return held.value;
  setHeld({ key, value });
  return value;
};

/** One runner of the choice of repository workflows. */
export type WorkflowSourceOption = {
  readonly runner: RunnerSummary;
  /** Why the runner adds no workflow, in a few words. Null also during its first read. */
  readonly problem: string | null;
  readonly disabled: boolean;
};

/** The choice of the checkout that adds its repository workflows to the workflow step. */
export type WorkflowSourceChoice = {
  /** The chosen runner, or null without repository workflows. */
  readonly runnerId: string | null;
  readonly options: readonly WorkflowSourceOption[];
  /** What is wrong with some workflow files of the chosen checkout, or null. */
  readonly issues: string | null;
  /** The longest workflow list among the choices, so the form keeps its size after a choice. */
  readonly longestList: number;
  readonly select: (runnerId: string | null) => void;
};

/** The question for a checkout in the workflow step, or null while the form does not ask it. */
const workflowSourceChoice = ({
  step,
  checkouts,
  chosenId,
  asks,
  issueType,
  issues,
  longestList,
  select,
}: {
  step: ComposerStep;
  checkouts: readonly WorkflowCheckout[];
  chosenId: string | null;
  /** True while a checkout can add a workflow for the type. */
  asks: boolean;
  issueType: IssueType | null;
  /** What is wrong with some workflow files of the checkout that the form reads. */
  issues: string | null;
} & Pick<WorkflowSourceChoice, "longestList" | "select">): WorkflowSourceChoice | null => {
  if (step !== "workflow" || checkouts.length === 0 || (chosenId === null && !asks)) return null;
  const options = checkouts.map(({ runner, problem, workflows }): WorkflowSourceOption => {
    const adds = workflowsForIssueType(workflows.filter(isRepositoryWorkflow), issueType);
    const noWorkflows = workflows.length > 0 && adds.length === 0 ? "No workflows" : null;
    return {
      runner,
      problem: problem ?? noWorkflows,
      disabled: runner.runnerId !== chosenId && (problem !== null || adds.length === 0),
    };
  });
  const chosen = checkouts.find(({ runner }) => runner.runnerId === chosenId);
  return {
    runnerId: chosenId,
    options,
    issues: chosen?.problem === null ? issues : null,
    longestList,
    select,
  };
};

/** Why repository workflows are missing, when the form does not ask for a checkout. */
const missingWorkflowsError = (
  checkouts: readonly WorkflowCheckout[],
  chosenId: string | null,
  addable: readonly CatalogWorkflow[],
  /** The error of the only checkout, which the form reads without a question. */
  onlyCheckoutError: string | null,
): string | null => {
  if (checkouts.length === 0) return onlyCheckoutError;
  if (chosenId !== null || addable.length > 0) return null;
  return checkouts.find(({ error }) => error)?.error ?? null;
};

/**
 * The workflow of the task form. A new task can offer the enabled workflows of the repository:
 * the type comes first, then a workflow that takes it. When several checkouts can add repository
 * workflows, the workflow step asks for one. An edited task keeps its own workflow.
 */
export const useTaskEditorWorkflow = ({
  task,
  workspaceId,
  workspace,
  open,
  offerWorkflowChoice = false,
  state,
  dispatch,
}: {
  task: TaskCard | null;
  workspaceId: string | null;
  workspace: WorkspaceRecord | undefined;
  open: boolean;
  offerWorkflowChoice: boolean | undefined;
  state: Pick<
    TaskCreateModalState,
    "step" | "selectedCreateIssueType" | "selectedWorkflowId" | "workflowRunnerId"
  >;
  dispatch: Dispatch<TaskCreateModalAction>;
}) => {
  const { step, selectedCreateIssueType: issueType } = state;
  const { source, checkouts } = useTaskWorkflowCheckouts(
    offerWorkflowChoice && !task ? workspace : undefined,
    open,
    state.workflowRunnerId,
  );
  const workflowRead = useTaskFormWorkflow(
    task,
    workspaceId ? { workspaceId } : null,
    open,
    offerWorkflowChoice ? state.selectedWorkflowId : null,
    source,
  );
  const { taskWorkflow, defaultWorkflow } = workflowRead;
  const documentCodes = useMemo(
    () =>
      taskWorkflow?.definition.artifacts
        .filter(({ kind }) => kind === "document")
        .map(({ id }) => id) ?? [],
    [taskWorkflow],
  );
  const offered = offerWorkflowChoice ? workflowRead.workflowChoices : NO_WORKFLOWS;
  const usable = checkouts.filter(({ problem }) => problem === null);
  const addable = usable.flatMap(({ workflows }) => workflows.filter(isRepositoryWorkflow));
  const chosenId = source?.runnerId ?? null;
  // A read that ends must not change the steps, the choice, or the size under the user, so they
  // change only when the user moves. The first read of the workspace has nothing to keep.
  const held = useHeld(
    {
      steps: newTaskSteps(offered, addable, issueType),
      asks: chosenId !== null || workflowsForIssueType(addable, issueType).length > 0,
      longestList: Math.max(
        0,
        ...usable.map(({ workflows }) => workflowsForIssueType(workflows, issueType).length),
      ),
    },
    JSON.stringify([open, workspaceId, step, defaultWorkflow !== undefined]),
  );
  const steps = step === "workflow" ? WITH_WORKFLOW_STEP : held.steps;

  /** The current workflow while it stays a choice, else the first one. Null uses the default. */
  const keptWorkflowId = (workflows: readonly CatalogWorkflow[], type: IssueType | null) => {
    if (workflows.length <= 1) return null;
    const takers = workflowsForIssueType(workflows, type);
    const currentId = state.selectedWorkflowId ?? defaultWorkflow?.reference.id;
    const kept = takers.find(({ reference }) => reference.id === currentId);
    return (kept ?? takers[0])?.reference.id ?? null;
  };
  const selectWorkflow = useCallback(
    (workflowId: string): void => dispatch({ type: "workflowSelected", workflowId }),
    [dispatch],
  );
  const selectCreateIssueType = (type: IssueType): void =>
    dispatch({
      type: "issueTypeSelected",
      issueType: type,
      workflowId: keptWorkflowId(offered, type),
      next: newTaskSteps(offered, addable, type)[1]!,
    });
  const selectRunner = (runnerId: string | null): void => {
    const checkout = checkouts.find(({ runner }) => runner.runnerId === runnerId);
    dispatch({
      type: "workflowRunnerSelected",
      runnerId,
      workflowId: keptWorkflowId(
        checkout?.workflows ?? offered.filter((workflow) => !isRepositoryWorkflow(workflow)),
        issueType,
      ),
    });
  };

  const workflowSource = workflowSourceChoice({
    step,
    checkouts,
    chosenId,
    asks: held.asks,
    issueType,
    issues: workflowRead.checkout.issues,
    longestList: held.longestList,
    select: selectRunner,
  });

  const workflowSummary = useMemo<TaskWorkflowSummary | undefined>(
    () =>
      (offered.length > 1 || steps === WITH_WORKFLOW_STEP) && taskWorkflow
        ? {
            label: taskWorkflow.definition.label,
            fromRepository: isRepositoryWorkflow(taskWorkflow),
          }
        : undefined,
    [offered, steps, taskWorkflow],
  );
  const picked =
    issueType !== null &&
    (step === "type" || taskWorkflow?.issueTypes.includes(issueType) === true);
  const workflowsForType = useMemo(
    () => workflowsForIssueType(offered, issueType),
    [offered, issueType],
  );
  // Without its workflow, a new task shows the types of the default workflow.
  const typeWorkflow = taskWorkflow ?? defaultWorkflow;
  const formTypeChoices = useMemo(() => issueTypeChoices(typeWorkflow), [typeWorkflow]);
  const { before, after } = adjacentSteps(steps, step, picked);
  return {
    workflowRead,
    taskWorkflow,
    documentCodes,
    /** The types of the workflow of the task. */
    issueTypeChoices: formTypeChoices,
    /** The types of the first step: those of every workflow that the form can offer. */
    typeStepChoices:
      offered.length > 0 ? issueTypeChoicesOf([...offered, ...addable]) : formTypeChoices,
    /** The steps of a new task, the one source of the stepper and of Back and Continue. */
    steps,
    /** The step that Back opens, or null on the first step. */
    stepBefore: before,
    /** The step that Continue opens, or null when the step offers no Continue. */
    stepAfter: after,
    /** The picked workflow for the details form, or undefined without a workflow choice. */
    workflowSummary,
    /** The offered workflows that take the picked type. Empty before a type or without a choice. */
    workflowsForType,
    /** The choice of the checkout that adds its workflows, or null without a question. */
    workflowSource,
    /** Why repository workflows are missing, when the form does not ask for a checkout. */
    workflowSourceError: missingWorkflowsError(
      checkouts,
      chosenId,
      addable,
      workflowRead.checkout.error,
    ),
    selectCreateIssueType,
    selectWorkflow,
    /** The workflow that a new task names. Without a choice, the host uses the default. */
    createWith: offerWorkflowChoice ? taskWorkflow?.reference.id : undefined,
  };
};
