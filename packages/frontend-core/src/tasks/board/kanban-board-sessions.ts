import { isAgentSessionActivityActive } from "../../lib/agent-session-activity-state";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import {
  type ActiveTaskSessionContext,
  isKanbanActiveTaskSession,
  type KanbanTaskActivityState,
  type KanbanTaskSession,
  toKanbanTaskActivityState,
  toKanbanTaskSession,
} from "./kanban-task-activity";
import { compareActiveSessionForPrimary } from "./session-target-resolution";
import type { AgentSessionSummary } from "../../sessions/agent-sessions-store";

/** Derives context from groups sorted by compareActiveSessionForPrimary. */
export const deriveActiveTaskSessionContextByTaskId = (
  taskSessionsByTaskId: Map<string, KanbanTaskSession[]>,
): Map<string, ActiveTaskSessionContext> => {
  const contexts = new Map<string, ActiveTaskSessionContext>();
  for (const [taskId, sessions] of taskSessionsByTaskId) {
    const primary = sessions[0];
    if (
      primary &&
      isAgentSessionActivityActive(primary.activityState, primary.statusUnavailableReason)
    ) {
      contexts.set(taskId, { role: primary.role });
    }
  }
  return contexts;
};

export const buildTaskActivityStateByTaskId = (
  tasks: TaskCard[],
  taskSessionsByTaskId: Map<string, KanbanTaskSession[]>,
): Map<string, KanbanTaskActivityState> =>
  new Map(
    tasks.map((task) => [task.id, toKanbanTaskActivityState(taskSessionsByTaskId.get(task.id))]),
  );

export const getRequiredTaskActivityState = (
  taskActivityStateByTaskId: ReadonlyMap<string, KanbanTaskActivityState>,
  taskId: string,
): KanbanTaskActivityState => {
  const taskActivityState = taskActivityStateByTaskId.get(taskId);
  if (!taskActivityState) {
    throw new Error(`Missing Kanban task activity state for task ${taskId}`);
  }

  return taskActivityState;
};

/**
 * Partitions tasks so that waiting-input tasks appear first, followed by other active tasks,
 * followed by tasks without active sessions. Relative order within each partition is preserved.
 */
export const sortTasksByActivityState = (
  tasks: TaskCard[],
  taskActivityStateByTaskId: Map<string, KanbanTaskActivityState>,
): TaskCard[] => {
  const waitingInputTasks: TaskCard[] = [];
  const activeTasks: TaskCard[] = [];
  const idleTasks: TaskCard[] = [];

  for (const task of tasks) {
    const activityState = getRequiredTaskActivityState(taskActivityStateByTaskId, task.id);
    if (activityState === "waiting_input") {
      waitingInputTasks.push(task);
      continue;
    }
    if (activityState === "active") {
      activeTasks.push(task);
      continue;
    }

    idleTasks.push(task);
  }

  return [...waitingInputTasks, ...activeTasks, ...idleTasks];
};

export const buildTaskSessionsByTaskId = (
  sessions: AgentSessionSummary[],
): Map<string, KanbanTaskSession[]> => {
  const sessionsByTaskId = new Map<string, KanbanTaskSession[]>();
  for (const session of sessions) {
    if (!isKanbanActiveTaskSession(session) && !session.statusUnavailableReason) {
      continue;
    }

    const taskSession = toKanbanTaskSession(session);
    const existing = sessionsByTaskId.get(session.taskId);
    if (existing) {
      existing.push(taskSession);
    } else {
      sessionsByTaskId.set(session.taskId, [taskSession]);
    }
  }

  for (const taskSessions of sessionsByTaskId.values()) {
    taskSessions.sort(compareActiveSessionForPrimary);
  }

  return sessionsByTaskId;
};
