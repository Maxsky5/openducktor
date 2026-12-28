import {
  resolveAgentStudioDefaultRoleForTask,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
  taskSessionHistory,
} from "@openducktor/workflows";
import { isAgentSessionActivityActive } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import {
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  toAgentSessionIdentity,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { compareAgentSessionRecency } from "@openducktor/frontend-core/lib/agent-session-options";
import {
  type AgentSessionSummary,
  toAgentSessionSummary,
} from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { isWorkflowAgentSession } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/workflow-session";
import type {
  AgentSessionIdentity,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentSessionReadModelLoadState } from "@openducktor/frontend-core/types/agent-session-read-model";

type AgentStudioViewSessionSelection = {
  role: AgentRole | null;
  sessionIdentity: AgentSessionIdentity | null;
  sessionSummary: AgentSessionSummary | null;
};

type AgentStudioSessionSelectionInput = {
  sessionsForTask: AgentSessionSummary[];
  sessionExternalId: string | null;
  hasExplicitRoleParam: boolean;
  roleFromQuery: AgentRole | null;
  selectedTask: TaskCard | null;
  keepExplicitRoleSessionless?: boolean;
};

const isActiveSessionSelectionCandidate = (session: AgentSessionSummary): boolean =>
  isAgentSessionActivityActive(session.activityState, session.statusUnavailableReason);

export const resolveAgentStudioSessionSelection = ({
  sessionsForTask,
  sessionExternalId,
  hasExplicitRoleParam,
  roleFromQuery,
  selectedTask,
  keepExplicitRoleSessionless = false,
}: AgentStudioSessionSelectionInput): {
  sessionSummary: AgentSessionSummary | null;
  role: AgentRole | null;
} => {
  const latestSession = (
    matches: (session: AgentSessionSummary) => boolean,
  ): AgentSessionSummary | null =>
    sessionsForTask.filter(matches).toSorted(compareAgentSessionRecency)[0] ?? null;
  const latestSessionByRole = (role: AgentRole | null) =>
    latestSession((session) => session.role === role);

  const toSelection = (role: AgentRole | null, session: AgentSessionSummary | null) => {
    return {
      sessionSummary: session,
      role,
    };
  };

  if (sessionExternalId) {
    const explicitSession =
      sessionsForTask.find((session) => session.externalSessionId === sessionExternalId) ?? null;
    if (explicitSession) {
      return toSelection(explicitSession.role, explicitSession);
    }
    return toSelection(roleFromQuery, null);
  }

  if (hasExplicitRoleParam) {
    if (keepExplicitRoleSessionless) {
      return toSelection(roleFromQuery, null);
    }
    return toSelection(roleFromQuery, latestSessionByRole(roleFromQuery));
  }

  const activeSessionSummary = latestSession(isActiveSessionSelectionCandidate);
  if (activeSessionSummary) {
    return toSelection(activeSessionSummary.role, activeSessionSummary);
  }

  if (!selectedTask) {
    return toSelection(roleFromQuery, null);
  }

  const defaultRole = resolveAgentStudioDefaultRoleForTask(selectedTask);
  const history = taskSessionHistory(selectedTask);
  for (const role of history.roles) {
    const preferred = latestSessionByRole(role);
    if (preferred) return toSelection(role, preferred);
  }
  const fallbackSession = history.latest ? latestSession(() => true) : null;
  return toSelection(fallbackSession?.role ?? defaultRole ?? roleFromQuery, fallbackSession);
};

export type AgentStudioRouteSessionResolution =
  | { kind: "none" }
  | { kind: "pending"; sessionExternalId: string }
  | { kind: "found"; session: AgentSessionSummary }
  | { kind: "missing"; sessionExternalId: string }
  | { kind: "failed"; sessionExternalId: string; message: string };

export const resolveAgentStudioRouteSession = ({
  isWorkspaceRestorePending,
  isLoadingTasks,
  sessionReadModelLoadState,
  sessions,
  taskId,
  sessionExternalId,
  sessionIdentity = null,
}: {
  isWorkspaceRestorePending: boolean;
  isLoadingTasks: boolean;
  sessionReadModelLoadState: AgentSessionReadModelLoadState;
  sessions: AgentSessionSummary[];
  taskId: string;
  sessionExternalId: string | null;
  sessionIdentity?: AgentSessionIdentity | null;
}): AgentStudioRouteSessionResolution => {
  if (isWorkspaceRestorePending || !sessionExternalId) {
    return { kind: "none" };
  }

  // Without the complete identity, the external ID must match exactly one session of the task.
  const matches = sessions.filter(
    (entry) =>
      entry.taskId === taskId &&
      (sessionIdentity
        ? matchesAgentSessionIdentity(entry, sessionIdentity)
        : entry.externalSessionId === sessionExternalId),
  );
  if (matches.length > 1) {
    return {
      kind: "failed",
      sessionExternalId,
      message: `More than one session of this task has the session ID "${sessionExternalId}". Open the session from the session list.`,
    };
  }
  const [session] = matches;
  if (session) {
    return { kind: "found", session };
  }

  if (sessionReadModelLoadState.kind === "failed") {
    return {
      kind: "failed",
      sessionExternalId,
      message: sessionReadModelLoadState.message,
    };
  }

  if (isLoadingTasks || sessionReadModelLoadState.kind !== "ready") {
    return { kind: "pending", sessionExternalId };
  }

  return { kind: "missing", sessionExternalId };
};

export const resolveAgentStudioViewSessionSelection = ({
  sessionSummaries,
  sessionExternalId,
  sessionIdentity,
  hasExplicitRoleParam,
  roleFromQuery,
  selectedTask,
  keepExplicitRoleSessionless = false,
}: {
  sessionSummaries: AgentSessionSummary[];
  sessionExternalId: string | null;
  sessionIdentity: AgentSessionIdentity | null;
  hasExplicitRoleParam: boolean;
  roleFromQuery: AgentRole | null;
  selectedTask: TaskCard | null;
  keepExplicitRoleSessionless?: boolean;
}): AgentStudioViewSessionSelection => {
  if (sessionIdentity) {
    const matchingCandidate =
      sessionSummaries.find((summary) => matchesAgentSessionIdentity(summary, sessionIdentity)) ??
      null;
    return {
      role: matchingCandidate?.role ?? roleFromQuery,
      sessionIdentity,
      sessionSummary: matchingCandidate,
    };
  }

  const selection = resolveAgentStudioSessionSelection({
    sessionsForTask: sessionSummaries,
    sessionExternalId,
    hasExplicitRoleParam,
    roleFromQuery,
    selectedTask,
    keepExplicitRoleSessionless,
  });
  return {
    role: selection.role,
    sessionIdentity: selection.sessionSummary
      ? toAgentSessionIdentity(selection.sessionSummary)
      : null,
    sessionSummary: selection.sessionSummary,
  };
};

const isLiveAgentSessionState = (
  session: AgentSessionSummary | AgentSessionState,
): session is AgentSessionState => "messages" in session;

export const resolveAgentStudioBuilderSessionsForTask = ({
  taskId,
  candidateSessions,
  role,
}: {
  taskId: string;
  role: string;
  candidateSessions: Array<AgentSessionSummary | AgentSessionState | null>;
}): AgentSessionSummary[] => {
  const seenSessionKeys = new Set<string>();
  const sessions: AgentSessionSummary[] = [];

  for (const session of candidateSessions) {
    if (!session) {
      continue;
    }
    if (isLiveAgentSessionState(session)) {
      if (
        !isWorkflowAgentSession(session) ||
        session.sessionAssociation.role !== role ||
        session.sessionAssociation.taskId !== taskId
      ) {
        continue;
      }
    } else if (session.role !== role || session.taskId !== taskId) {
      continue;
    }
    const sessionKey = agentSessionIdentityKey(session);
    if (seenSessionKeys.has(sessionKey)) {
      continue;
    }
    seenSessionKeys.add(sessionKey);
    sessions.push(isLiveAgentSessionState(session) ? toAgentSessionSummary(session) : session);
  }

  return sessions;
};
