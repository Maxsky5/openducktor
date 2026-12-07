import { TASK_CLOSED_STATE, type AgentWorkflowState } from "@openducktor/contracts";
import {
  isAgentSessionActivityActive,
  isAgentSessionActivityWorking,
} from "./agent-session-activity-state";
import {
  failingReviewVerdict,
  resolveAgentStudioDefaultRoleForTask,
  taskNeedsInput,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import type {
  WorkflowStepAttentionVariant,
  WorkflowStepAvailability,
  WorkflowStepLiveSession,
  WorkflowStepPresentation,
  WorkflowStepRailState,
} from "../types/agent-workflow";

const reviewRejections = (task: TaskCard) => {
  const steps = task.workflowSteps;
  const rejected = steps.filter((step) =>
    step.outputs.some((code) => failingReviewVerdict(task, code)),
  );
  const checked = rejected.map((step) =>
    steps
      .slice(0, steps.indexOf(step))
      .findLast((before) => before.kind === "agent" && before.required),
  );
  return { rejected, checked };
};

/**
 * Whether a role ran for the task: it has a session, or its step wrote an output. A step that
 * completes on a state, such as Builder on Closed, completes also when the user closes the task
 * before the role runs.
 */
const roleRan = (task: TaskCard, role: AgentRole, hasSession: boolean): boolean =>
  hasSession ||
  task.workflowSteps.some(
    (step) =>
      step.kind === "agent" &&
      step.roleId === role &&
      step.outputs.some((code) => task.artifactSummary[code]?.present === true),
  );

export const buildRoleWorkflowState = ({
  task,
  role,
  workflow,
  liveSession,
  hasSession,
  waitingOnBackground,
}: {
  task: TaskCard | null;
  role: AgentRole;
  workflow: AgentWorkflowState;
  liveSession: WorkflowStepLiveSession;
  /** The role has a session for the task. */
  hasSession: boolean;
  /** The running session waits on background tasks. */
  waitingOnBackground: boolean;
}): WorkflowStepPresentation => {
  const availability = workflowAvailability(workflow);
  const active = isActive(liveSession);
  const paused = liveSession === "idle" || liveSession === "stopped";
  const resting = paused || liveSession === "none";
  const rejections = task ? reviewRejections(task) : { rejected: [], checked: [] };
  const isRoleStep = (step: TaskCard["workflowSteps"][number] | undefined) =>
    step?.kind === "agent" && step.roleId === role;
  const closedBeforeRun =
    task !== null && task.status === TASK_CLOSED_STATE && !roleRan(task, role, hasSession);
  let completion: WorkflowStepPresentation["completion"] = "not_started";
  const noNewReviewRuns = !workflow.available || resting;
  if (rejections.rejected.some(isRoleStep) && noNewReviewRuns) completion = "rejected";
  else if ((workflow.completed && !closedBeforeRun) || rejections.checked.some(isRoleStep))
    completion = "done";
  else if (active || (paused && workflow.available)) completion = "in_progress";
  const needsInput =
    task !== null &&
    taskNeedsInput(task) &&
    (resting || liveSession === "waiting_input") &&
    role === resolveAgentStudioDefaultRoleForTask(task);
  return {
    tone: needsInput ? "waiting_input" : workflowTone({ availability, completion, liveSession }),
    availability,
    completion,
    liveSession,
    waitingOnBackground: waitingOnBackground && liveSession === "running",
  };
};

export const buildHumanWorkflowState = (step: {
  required: boolean;
  available: boolean;
  completed: boolean;
}): WorkflowStepPresentation => {
  const availability = step.available ? (step.required ? "available" : "optional") : "blocked";
  return {
    availability,
    completion: step.completed ? "done" : "not_started",
    tone: step.completed ? "done" : availability,
    liveSession: "none",
    waitingOnBackground: false,
  };
};

type WorkflowRailEntry = {
  state: WorkflowStepPresentation;
  /** The step has a session to open. */
  hasSession: boolean;
};

export const workflowStepRailState = (entry: WorkflowRailEntry): WorkflowStepRailState => {
  const attentionVariant = workflowStepAttentionVariant(entry);
  return { hint: workflowStepHint(entry, attentionVariant), attentionVariant };
};

const workflowStepAttentionVariant = (entry: WorkflowRailEntry): WorkflowStepAttentionVariant => {
  if (entry.state.liveSession === "waiting_input") {
    return "session_waiting_input";
  }

  if (entry.state.tone === "waiting_input") {
    return "blocked_task";
  }

  return "none";
};

const workflowStepHint = (
  entry: WorkflowRailEntry,
  attentionVariant: WorkflowStepAttentionVariant,
): string => {
  if (attentionVariant === "session_waiting_input") {
    return "Session is waiting for input";
  }
  if (attentionVariant === "blocked_task") {
    return "Task is blocked and waiting for user action";
  }
  if (entry.state.waitingOnBackground) {
    return "Session is running and waiting on background tasks";
  }
  if (isWorking(entry.state.liveSession)) {
    return "Step in progress";
  }
  if (entry.state.liveSession === "error") {
    return "Latest session failed";
  }
  if (entry.state.tone === "failed") {
    if (entry.hasSession) {
      return "Open latest failed session for this role";
    }
    return "Step failed before a session could start";
  }
  if (entry.state.completion === "rejected") {
    return "Latest review rejected this task";
  }
  if (entry.hasSession) {
    return "Open latest relevant session for this role";
  }
  if (entry.state.tone === "available") {
    return "No session yet for this role";
  }
  if (entry.state.tone === "optional") {
    return "Optional step for this task";
  }
  return "Blocked by workflow state";
};

const workflowAvailability = (workflow: AgentWorkflowState): WorkflowStepAvailability => {
  if (workflow.canSkip && workflow.available) return "optional";
  return workflow.available ? "available" : "blocked";
};

const isWorking = (liveSession: WorkflowStepLiveSession): boolean =>
  liveSession !== "none" && isAgentSessionActivityWorking(liveSession);

const isActive = (liveSession: WorkflowStepLiveSession): boolean =>
  liveSession !== "none" && (isAgentSessionActivityActive(liveSession) || liveSession === "error");

const workflowTone = ({
  availability,
  completion,
  liveSession,
}: Pick<
  WorkflowStepPresentation,
  "availability" | "completion" | "liveSession"
>): WorkflowStepPresentation["tone"] => {
  if (completion === "rejected") return "rejected";
  if (liveSession === "waiting_input") return "waiting_input";
  if (isWorking(liveSession)) return "in_progress";
  if (liveSession === "error") return "failed";
  if (completion === "done") return "done";
  if (completion === "in_progress") return "in_progress";
  return availability;
};
