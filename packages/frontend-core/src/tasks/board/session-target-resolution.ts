import type { AgentSessionRecord } from "@openducktor/contracts";
import type { KanbanTaskSession } from "./kanban-task-activity";
import {
  compareActiveAgentSessionActivityState,
  isAgentSessionActivityActive,
} from "../../lib/agent-session-activity-state";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { type WorkflowRoleId as AgentRole } from "@openducktor/workflows";

export type SessionTargetOptions = {
  session: AgentSessionIdentity;
};

type PrimarySessionOrderingCandidate = {
  runnerId: AgentSessionIdentity["runnerId"];
  externalSessionId: string;
  runtimeKind: AgentSessionIdentity["runtimeKind"];
  workingDirectory: AgentSessionIdentity["workingDirectory"];
  activityState: KanbanTaskSession["activityState"];
  statusUnavailableReason?: KanbanTaskSession["statusUnavailableReason"];
  startedAt?: string;
};

export const compareActiveSessionForPrimary = (
  left: PrimarySessionOrderingCandidate,
  right: PrimarySessionOrderingCandidate,
): number => {
  const leftActivity = isAgentSessionActivityActive(
    left.activityState,
    left.statusUnavailableReason,
  )
    ? left.activityState
    : null;
  const rightActivity = isAgentSessionActivityActive(
    right.activityState,
    right.statusUnavailableReason,
  )
    ? right.activityState
    : null;
  const activityPriority =
    leftActivity && rightActivity
      ? compareActiveAgentSessionActivityState(leftActivity, rightActivity)
      : Number(rightActivity !== null) - Number(leftActivity !== null);
  if (activityPriority !== 0) {
    return activityPriority;
  }

  if (left.startedAt === undefined && right.startedAt !== undefined) return 1;
  if (right.startedAt === undefined && left.startedAt !== undefined) return -1;
  if (left.startedAt !== undefined && right.startedAt !== undefined) {
    const startedAtOrder = Date.parse(right.startedAt) - Date.parse(left.startedAt);
    if (startedAtOrder !== 0) return startedAtOrder;
  }

  const leftIdentityKey = agentSessionIdentityKey(left);
  const rightIdentityKey = agentSessionIdentityKey(right);
  if (leftIdentityKey === rightIdentityKey) {
    return 0;
  }

  return leftIdentityKey > rightIdentityKey ? -1 : 1;
};

export const resolvePreferredActiveSession = (
  taskSessions: readonly KanbanTaskSession[],
  role: AgentRole,
): KanbanTaskSession | null => {
  const matchingTaskSessions = taskSessions.filter((session) => session.role === role);
  if (matchingTaskSessions.length === 0) {
    return null;
  }

  const [session] = matchingTaskSessions.toSorted(compareActiveSessionForPrimary);
  return session ?? null;
};

const resolveLatestHistoricalSessionByRole = (
  historicalSessions: readonly AgentSessionRecord[],
  role: AgentRole,
): AgentSessionRecord | null => {
  const matchingTaskAgentSessions = historicalSessions
    .filter((session) => session.role === role)
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));
  return matchingTaskAgentSessions[0] ?? null;
};

export const resolveHistoricalSessionRoles = (
  historicalSessions: readonly AgentSessionRecord[],
): AgentRole[] => {
  const sortedTaskAgentSessions = historicalSessions.toSorted(
    (left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt),
  );
  const roles: AgentRole[] = [];
  const seenRoles = new Set<AgentRole>();

  for (const session of sortedTaskAgentSessions) {
    const role = session.role;
    if (seenRoles.has(role)) {
      continue;
    }
    seenRoles.add(role);
    roles.push(role);
  }

  return roles;
};

export const resolveSessionTargetOptions = (
  historicalSessions: readonly AgentSessionRecord[],
  taskSessions: readonly KanbanTaskSession[],
  role: AgentRole,
): SessionTargetOptions | undefined => {
  const activeSession = resolvePreferredActiveSession(taskSessions, role);
  const historicalSession = resolveLatestHistoricalSessionByRole(historicalSessions, role);
  const session = activeSession ?? historicalSession;

  if (!session) {
    return undefined;
  }

  return {
    session,
  };
};
