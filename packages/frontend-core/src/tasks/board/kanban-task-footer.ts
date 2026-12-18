import type { AgentSessionRecord, WorkflowActionSurface } from "@openducktor/contracts";
import {
  resolveTaskCardActions,
  taskHasSessionPage,
  type TaskWorkflowAction,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import {
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
} from "../../lib/agent-session-identity";
import {
  canRunCoreTaskActions,
  CLOSE_TASK_ACTION,
  type CoreTaskAction,
} from "../workflow/core-task-actions";
import { eventActionStep } from "../workflow/task-action-destination";
import { isAgentSessionActivityActive } from "../../lib/agent-session-activity-state";
import type { KanbanTaskActivityState, KanbanTaskSession } from "./kanban-task-activity";
import {
  resolveHistoricalSessionRoles,
  resolvePreferredActiveSession,
  resolveSessionTargetOptions,
  type SessionTargetOptions,
} from "./session-target-resolution";

/**
 * How an active session shows on a card: it needs input, or it runs. A running session that waits
 * on background tasks shows the Background style of Running.
 */
export type KanbanPrimarySessionState = "waiting_input" | "running" | "background";

/**
 * The tone of the frame of a task card, or null when no session of the task is active. A card
 * whose active sessions all wait on background tasks shows the Background style of Running.
 */
export const kanbanCardSessionTone = (
  state: KanbanTaskActivityState,
  taskSessions: readonly KanbanTaskSession[],
): KanbanPrimarySessionState | null => {
  let active = false;
  let allWaitOnBackground = true;
  for (const session of taskSessions) {
    if (!isAgentSessionActivityActive(session.activityState, session.statusUnavailableReason))
      continue;
    active = true;
    if (!session.waitingOnBackground) allWaitOnBackground = false;
  }
  if (!active) return null;
  if (state === "waiting_input") return "waiting_input";
  return allWaitOnBackground ? "background" : "running";
};

export type WorkflowPendingState = {
  isSessionStarting: boolean;
  approvingTaskId: string | null;
  requestingChangesTaskId: string | null;
  resettingImplementationTaskId: string | null;
};

export type CardLayout = { contentRevision: string; hasSessionShortcuts: boolean };

export const getTaskFooter = ({
  task,
  taskSessions,
  historicalSessions,
  hasActiveSession,
  activeSessionRole,
  taskActivityState,
  pendingState,
  mergedTarget,
  autoCloseFailure,
  surface = "kanban",
}: FooterInputs): Footer => {
  // A merged task proposes the core Close Task, so every workflow action follows it.
  const leadingCoreAction =
    (mergedTarget !== undefined || autoCloseFailure !== undefined) && canRunCoreTaskActions(task)
      ? CLOSE_TASK_ACTION
      : null;
  const resolved = resolveTaskCardActions(task, {
    surface,
    hasActiveSession,
    historicalSessionRoles: resolveHistoricalSessionRoles(historicalSessions),
    activeSessionRole: activeSessionRole || undefined,
  });
  const sessions = task.taskWorkflow.sessionViews.map((view) => ({
    ...view,
    options: resolveSessionTargetOptions(historicalSessions, taskSessions, view.role),
  }));
  const primaryActiveSession =
    taskHasSessionPage(task) && hasActiveSession && activeSessionRole
      ? resolvePreferredActiveSession(taskSessions, activeSessionRole)
      : null;
  const resolvedPrimarySession = sessions.find(
    (session) => session.action === resolved.primaryAction,
  );
  // Active sessions lead even on workflows that declare no view action for that role.
  const leadingActiveSession =
    !leadingCoreAction &&
    primaryActiveSession &&
    !(
      resolvedPrimarySession?.role === primaryActiveSession.role &&
      matchesAgentSessionIdentity(resolvedPrimarySession.options?.session, primaryActiveSession)
    )
      ? primaryActiveSession
      : null;
  const workflowActions =
    leadingCoreAction || leadingActiveSession
      ? {
          primaryAction: null,
          secondaryActions: resolved.allActions,
          allActions: resolved.allActions,
        }
      : resolved;
  const primarySession = sessions.find(
    (session) => session.action === workflowActions.primaryAction,
  );
  const leadingSessionIdentity = leadingActiveSession ?? primarySession?.options?.session;
  // A link for each agent step role with a session, also without an Open button in the workflow.
  const shortcuts = !taskHasSessionPage(task)
    ? []
    : task.taskWorkflow.sessionLinks.flatMap((link) => {
        const linkOptions = resolveSessionTargetOptions(
          historicalSessions,
          taskSessions,
          link.role,
        );
        if (
          !linkOptions ||
          matchesAgentSessionIdentity(linkOptions.session, leadingSessionIdentity)
        )
          return [];
        return [{ ...link, options: linkOptions }];
      });
  const secondaryActions = workflowActions.secondaryActions.filter((action) => {
    const target = sessions.find((session) => session.action === action)?.options?.session;
    return (
      !matchesAgentSessionIdentity(target, leadingSessionIdentity) &&
      !shortcuts.some((session) => matchesAgentSessionIdentity(target, session.options.session))
    );
  });
  const disabledActions = workflowActions.allActions.filter((action) => {
    const session = sessions.find((entry) => entry.action === action);
    if (session) return !session.options;
    const { kind } = task.taskWorkflow.action(action);
    if (kind === "session") return pendingState?.isSessionStarting ?? false;
    if (kind === "approval") return pendingState?.approvingTaskId === task.id;
    switch (eventActionStep(task.taskWorkflow, action)) {
      case "feedback":
        return pendingState?.requestingChangesTaskId === task.id;
      case "confirm":
        return pendingState?.resettingImplementationTaskId === task.id;
      default:
        return false;
    }
  });
  const waitsForInput =
    primaryActiveSession?.activityState === "waiting_input" ||
    (taskActivityState === "waiting_input" && hasActiveSession);
  let primarySessionState: KanbanPrimarySessionState = "running";
  if (waitsForInput) primarySessionState = "waiting_input";
  else if (primaryActiveSession?.waitingOnBackground) primarySessionState = "background";

  return {
    sessions,
    shortcuts,
    actions: { ...workflowActions, secondaryActions },
    leadingCoreAction,
    leadingActiveSession,
    disabledActions,
    primaryActiveSession,
    primarySessionState,
  };
};

export const getCardLayout = (inputs: FooterInputs): CardLayout => {
  const footer = getTaskFooter(inputs);
  const { task } = inputs;
  const contentRevision = JSON.stringify([
    task.updatedAt,
    task.title,
    task.status,
    task.issueType,
    task.priority,
    task.labels,
    task.availableActions,
    task.pullRequest,
    task.sourceIssue,
    task.artifactSummary,
    inputs.hasActiveSession,
    inputs.activeSessionRole,
    inputs.taskActivityState,
    inputs.mergedTarget,
    inputs.autoCloseFailure,
    inputs.taskSessions.map((session) => [
      agentSessionIdentityKey(session),
      session.role,
      session.startedAt,
      session.activityState,
      session.statusUnavailableReason,
    ]),
    inputs.historicalSessions.map((session) => [
      agentSessionIdentityKey(session),
      session.role,
      session.startedAt,
    ]),
    footer.leadingCoreAction?.id,
    footer.leadingActiveSession ? agentSessionIdentityKey(footer.leadingActiveSession) : null,
    footer.primarySessionState,
    footer.actions.primaryAction,
    footer.actions.secondaryActions,
    footer.disabledActions,
    footer.shortcuts.map((session) => [
      session.role,
      agentSessionIdentityKey(session.options.session),
    ]),
  ]);
  return { contentRevision, hasSessionShortcuts: footer.shortcuts.length > 0 };
};

type RoleSession = { role: string; action: string; label: string } & {
  options: ReturnType<typeof resolveSessionTargetOptions>;
};

type Footer = {
  sessions: RoleSession[];
  /** A link to the session of each agent step role, without the main session of the card. */
  shortcuts: { role: string; label: string; options: SessionTargetOptions }[];
  actions: ReturnType<typeof resolveTaskCardActions>;
  /** The core action that leads before every workflow action, such as Close Task when merged. */
  leadingCoreAction: CoreTaskAction | null;
  /** The active session that leads directly when no workflow view action opens it. */
  leadingActiveSession: KanbanTaskSession | null;
  disabledActions: TaskWorkflowAction[];
  primaryActiveSession: KanbanTaskSession | null;
  /** How the primary active session shows: it needs input, runs, or runs in the Background style. */
  primarySessionState: KanbanPrimarySessionState;
};

type FooterInputs = {
  task: TaskCard;
  taskSessions: readonly KanbanTaskSession[];
  historicalSessions: readonly AgentSessionRecord[];
  hasActiveSession: boolean;
  activeSessionRole?: AgentRole | undefined;
  taskActivityState: KanbanTaskActivityState;
  pendingState?: WorkflowPendingState | undefined;
  /** The target that the task branch is merged into. */
  mergedTarget?: string | undefined;
  /** Why the pull request sync could not close the task. Close Task then leads. */
  autoCloseFailure?: string | undefined;
  /** The surface that shows the actions. The default is the Kanban card. */
  surface?: WorkflowActionSurface | undefined;
};
