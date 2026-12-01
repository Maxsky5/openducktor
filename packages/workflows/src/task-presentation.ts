import type {
  AgentWorkflowState,
  WorkflowActionEmphasis,
  WorkflowActionSurface,
  TaskRecordData,
} from "@openducktor/contracts";
import {
  TASK_BLOCKED_STATE,
  TASK_CLOSED_STATE,
  workflowActionSurfaceSchema,
} from "@openducktor/contracts";
import type { ResolvedTaskCard } from "./task-workflow-view";
import type { TaskWorkflow, TaskWorkflowHostEffect } from "./task-workflow/task-workflow";

export type TaskWorkflowAction = string;

const ALL_SURFACES = workflowActionSurfaceSchema.options;
type WorkflowActionDefinition = TaskWorkflow["definition"]["actions"][number];

const actionSurfaces = (action: WorkflowActionDefinition): readonly WorkflowActionSurface[] =>
  action.surfaces ?? ALL_SURFACES;
/** Whether a surface shows the action. */
export const actionShowsOn = (
  action: WorkflowActionDefinition,
  surface: WorkflowActionSurface,
): boolean => actionSurfaces(action).includes(surface);
export const actionEmphasis = (action: WorkflowActionDefinition): WorkflowActionEmphasis =>
  action.emphasis ?? "neutral";

export const taskIssueType = (
  task: Pick<ResolvedTaskCard, "id" | "issueType" | "taskWorkflow">,
) => {
  const choice = task.taskWorkflow.definition.issueTypes.find(({ id }) => id === task.issueType);
  if (!choice)
    throw new Error(
      `Task "${task.id}" has unknown issue type "${task.issueType}". Reload its workflow.`,
    );
  return choice;
};

export const roleWorkflowForTask = (
  task: ResolvedTaskCard | null | undefined,
  role: string,
): AgentWorkflowState => {
  if (!task) return { required: false, canSkip: true, available: false, completed: false };
  const state = task.agentWorkflows[role];
  if (!state)
    throw new Error(
      `Task "${task.id}" has no agent step for role "${role}". Refresh its workflow.`,
    );
  return state;
};
export const isRoleAvailableForTask = (
  task: ResolvedTaskCard | null | undefined,
  role: string,
): boolean => roleWorkflowForTask(task, role).available;
export const taskHasSessionPage = (task: ResolvedTaskCard): boolean =>
  task.status !== TASK_CLOSED_STATE;
/**
 * Whether a local direct merge of the task waits for its publication. Until the task closes, the
 * host rejects workflow events and Reset Task.
 */
export const taskWaitsForMergePublication = (
  task: Pick<TaskRecordData, "directMerge" | "status">,
): boolean => task.directMerge !== undefined && task.status !== TASK_CLOSED_STATE;
/**
 * The available actions of a task card. While a local direct merge waits for its publication, only
 * the approval that publishes it, the view actions, and the event actions that run `worktree.reset`
 * stay, so each client offers only what the host allows.
 */
export const availableTaskActions = (
  workflow: TaskWorkflow,
  task: Pick<TaskRecordData, "directMerge" | "status">,
  actions: string[],
): string[] =>
  taskWaitsForMergePublication(task)
    ? actions.filter((id) => {
        const action = workflow.action(id);
        return (
          action.kind === "approval" ||
          action.kind === "view" ||
          (action.kind === "event" && workflow.worktreeReset(action.eventId) !== undefined)
        );
      })
    : actions;
/** The verdict of a present review artifact when it rejects the work. */
export const failingReviewVerdict = (task: ResolvedTaskCard, code: string) => {
  const artifact = task.taskWorkflow.artifact(code);
  const state = task.artifactSummary[code];
  if (artifact?.kind !== "review" || !state?.present) return undefined;
  return artifact.verdicts.find(({ id, passes }) => id === state.verdict && !passes);
};
export const taskReviewRejection = (
  task: ResolvedTaskCard | null | undefined,
): { label: string; description: string } | null => {
  if (!task) return null;
  for (const artifact of task.taskWorkflow.definition.artifacts) {
    const verdict = failingReviewVerdict(task, artifact.id);
    if (verdict)
      return {
        label: `${artifact.shortLabel ?? artifact.label} ${verdict.label}`,
        description: `${artifact.label}: ${verdict.label}.`,
      };
  }
  return null;
};
export const isReviewRejectedTask = (task: ResolvedTaskCard | null | undefined): boolean =>
  taskReviewRejection(task) !== null;
export const taskNeedsInput = (task: ResolvedTaskCard): boolean =>
  task.status === TASK_BLOCKED_STATE;

type ResolveTaskCardActionsOptions = {
  include?: readonly string[] | undefined;
  hasActiveSession?: boolean | undefined;
  activeSessionRole?: string | undefined;
  historicalSessionRoles?: readonly string[] | undefined;
  surface?: WorkflowActionSurface | undefined;
};
export const resolveTaskCardActions = (
  task: ResolvedTaskCard,
  options: ResolveTaskCardActionsOptions = {},
) => {
  const surface = options.surface ?? "kanban";
  const declared = task.taskWorkflow;
  // A task without a session page has no session to open, so it shows no session view action.
  const sessionPage = taskHasSessionPage(task);
  const allowed = (id: string) =>
    (!options.include || options.include.includes(id)) &&
    actionShowsOn(declared.action(id), surface) &&
    (sessionPage || declared.viewActionRole(id) === undefined);
  const views = task.taskWorkflow.sessionViews;
  let enabled = task.availableActions.filter(allowed);
  if (options.hasActiveSession)
    enabled = enabled.filter((id) => declared.action(id).kind !== "session");
  enabled.push(
    ...views
      .filter(
        ({ action, role }) =>
          allowed(action) &&
          (options.historicalSessionRoles?.includes(role) || options.activeSessionRole === role),
      )
      .map(({ action }) => action),
  );
  const activeViews = views
    .filter(({ role }) => role === options.activeSessionRole)
    .map(({ action }) => action);
  const ahead = options.hasActiveSession
    ? [...activeViews, ...views.map(({ action }) => action)]
    : undefined;
  const ordered = declared.orderActions(task, [...new Set(enabled)], ahead);
  const primaryAction = ordered[0] ?? null;
  return { primaryAction, secondaryActions: ordered.slice(1), allActions: ordered };
};
export const taskActionLabel = (
  action: string,
  task: ResolvedTaskCard,
  options: { surface?: WorkflowActionSurface } = {},
): string => {
  const label = task.taskWorkflow.actionLabel(task, action);
  const declaration = task.taskWorkflow.action(action);
  return options.surface === "studio" &&
    declaration.studioLabel !== undefined &&
    label === declaration.label
    ? declaration.studioLabel
    : label;
};

/** The command that a task action runs. The host still checks the action when it runs. */
export type TaskActionCommand =
  | { kind: "view"; target: "session"; role: string }
  | { kind: "view"; target: "task_details" }
  | { kind: "session"; launchActionId: string }
  | { kind: "approval" }
  | {
      kind: "event";
      eventId: string;
      /** The host effects that the host runs before it commits the event. */
      effects: readonly TaskWorkflowHostEffect[];
      launchActionIds: readonly string[];
      /** A following launch collects the feedback of a person, so the client asks for it first. */
      collectsFeedback: boolean;
    };

export const resolveWorkflowAction = (
  task: ResolvedTaskCard,
  id: string,
  accessibleSessionRole?: string,
): TaskActionCommand => {
  const action = task.taskWorkflow.action(id);
  const sessionRole = task.taskWorkflow.viewActionRole(id);
  if (
    !task.availableActions.includes(id) &&
    !(sessionRole && sessionRole === accessibleSessionRole)
  )
    throw new Error(
      `Action "${action.label}" is unavailable for task "${task.id}". Reload the task and check its workflow.`,
    );
  if (action.kind === "view")
    return sessionRole
      ? { kind: "view", target: "session", role: sessionRole }
      : { kind: "view", target: action.target ?? "task_details" };
  if (action.kind === "session")
    return {
      kind: "session",
      launchActionId: task.taskWorkflow.actionLaunchAction(task, id),
    };
  if (action.kind === "approval") return { kind: "approval" };
  const launchActionIds = action.launchActionIds ?? [];
  return {
    kind: "event",
    eventId: action.eventId,
    effects: task.taskWorkflow.eventEffects(action.eventId),
    launchActionIds,
    collectsFeedback: launchActionIds.some(
      (launchId) => task.taskWorkflow.launchAction(launchId).context === "human_feedback",
    ),
  };
};
