import type { WorkflowRoleId } from "@openducktor/workflows";
import {
  getAgentSessionActivityStateFromSession,
  isAgentSessionLiveStateObserved,
  isAgentSessionWaitingOnBackgroundState,
} from "../lib/agent-session-activity-state";
import { agentSessionIdentityKey, toAgentSessionIdentity } from "../lib/agent-session-identity";
import type { AgentSessionCollection } from "./agent-session-collection";
import { listAgentSessions } from "./agent-session-collection";
import type {
  AgentSessionIdentity,
  AgentSessionState,
  WorkflowAgentSessionState,
} from "../types/agent-orchestrator";
import type { AgentSessionActivityState } from "../types/agent-session-activity";
import {
  type SessionReadModelLoadStates,
  sessionReadModelForRunner,
} from "../types/agent-session-read-model";
import { isWorkflowAgentSession } from "./agent-orchestrator/support/workflow-session";
import { sameSessionMcpOverrides } from "../session-mcp/session-mcp-overrides";

export type AgentSessionSummary = AgentSessionIdentity &
  Pick<
    WorkflowAgentSessionState,
    "title" | "startedAt" | "statusUnavailableReason" | "livePresence" | "runtimeProfileId"
  > & {
    workspaceId: string;
    taskId: WorkflowAgentSessionState["sessionAssociation"]["taskId"];
    role: WorkflowRoleId;
    activityState: AgentSessionActivityState;
    /** The running session has no reply and waits on background tasks. Only its style changes. */
    waitingOnBackground: boolean;
    pendingApprovalCount: number;
    pendingQuestionCount: number;
    selectedModel: AgentSessionState["selectedModel"];
    mcpServerOverrides?: AgentSessionState["mcpServerOverrides"];
  };

export type AgentActivitySessionsSnapshot = {
  workspaceId: string | null;
  sessions: AgentSessionSummary[];
  repositorySessions: RepositoryAgentSessionSummary[];
  pendingInputSessions: AgentSessionPendingInputSummary[];
};

export type AgentSessionPendingInputSummary = AgentSessionIdentity &
  Pick<AgentSessionSummary, "pendingApprovalCount" | "pendingQuestionCount">;

type RepositoryAgentSessionSummary = Omit<AgentSessionSummary, "workspaceId" | "taskId" | "role">;

type AgentActivitySnapshotSource = Pick<
  AgentSessionState,
  | "runnerId"
  | "externalSessionId"
  | "runtimeKind"
  | "workingDirectory"
  | "sessionAssociation"
  | "sideChatId"
  | "liveParentExternalSessionId"
  | "title"
  | "startedAt"
  | "selectedModel"
  | "runtimeProfileId"
  | "mcpServerOverrides"
  | "statusUnavailableReason"
  | "livePresence"
  | "status"
  | "foregroundTurnActive"
  | "pendingUserMessageStartedAt"
  | "backgroundTasks"
  | "backgroundResultPending"
  | "goal"
  | "pendingApprovals"
  | "pendingQuestions"
>;

/** True when every session field read by `createAgentActivitySnapshot` kept the same reference. */
export const hasSameActivitySnapshotFields = (
  previous: AgentActivitySnapshotSource,
  next: AgentActivitySnapshotSource,
): boolean =>
  previous.runnerId === next.runnerId &&
  previous.externalSessionId === next.externalSessionId &&
  previous.runtimeKind === next.runtimeKind &&
  previous.workingDirectory === next.workingDirectory &&
  previous.sessionAssociation === next.sessionAssociation &&
  previous.sideChatId === next.sideChatId &&
  previous.liveParentExternalSessionId === next.liveParentExternalSessionId &&
  previous.title === next.title &&
  previous.startedAt === next.startedAt &&
  previous.selectedModel === next.selectedModel &&
  previous.runtimeProfileId === next.runtimeProfileId &&
  previous.mcpServerOverrides === next.mcpServerOverrides &&
  previous.statusUnavailableReason === next.statusUnavailableReason &&
  previous.livePresence === next.livePresence &&
  previous.status === next.status &&
  previous.foregroundTurnActive === next.foregroundTurnActive &&
  previous.pendingUserMessageStartedAt === next.pendingUserMessageStartedAt &&
  previous.backgroundTasks === next.backgroundTasks &&
  previous.backgroundResultPending === next.backgroundResultPending &&
  previous.goal === next.goal &&
  previous.pendingApprovals === next.pendingApprovals &&
  previous.pendingQuestions === next.pendingQuestions;

export const createEmptyAgentActivitySnapshot = (
  workspaceId: string | null,
): AgentActivitySessionsSnapshot => createActivitySnapshot(workspaceId, []);

export const createAgentActivitySnapshot = ({
  collection,
  previous,
  workspaceId,
  pendingHandoffMembers,
}: {
  collection: AgentSessionCollection;
  previous: AgentActivitySessionsSnapshot;
  workspaceId: string | null;
  pendingHandoffMembers?: ReadonlySet<string>;
}): AgentActivitySessionsSnapshot => {
  const previousSummaryByIdentity = new Map(
    previous.sessions.map((summary) => [agentSessionIdentityKey(summary), summary]),
  );
  const sessions = sortNewestFirst(listAgentSessions(collection));
  const nextActivitySessions = sessions.flatMap((session): AgentSessionSummary[] => {
    if (
      !isWorkflowAgentSession(session) ||
      session.sideChatId !== undefined ||
      session.liveParentExternalSessionId !== undefined ||
      pendingHandoffMembers?.has(agentSessionIdentityKey(session))
    ) {
      return [];
    }
    const nextSummary = toAgentSessionSummary(session);
    const previousSummary = previousSummaryByIdentity.get(agentSessionIdentityKey(session));
    return sameTaskSummary(previousSummary, nextSummary) && previousSummary
      ? [previousSummary]
      : [nextSummary];
  });
  const activitySessions = reuseArray(previous.sessions, nextActivitySessions);
  const repositorySessions = repositoryActivitySummaries(sessions, previous.repositorySessions);
  const pendingInputSessions = pendingInputCounts(sessions, previous.pendingInputSessions);

  return previous.workspaceId === workspaceId &&
    previous.sessions === activitySessions &&
    previous.repositorySessions === repositorySessions &&
    previous.pendingInputSessions === pendingInputSessions
    ? previous
    : createActivitySnapshot(
        workspaceId,
        activitySessions,
        repositorySessions,
        pendingInputSessions,
      );
};

export function toAgentSessionSummary(session: AgentSessionState): AgentSessionSummary {
  if (!isWorkflowAgentSession(session)) {
    throw new Error(
      `Cannot create an activity session summary for ${session.sessionAssociation.kind} session '${session.externalSessionId}'.`,
    );
  }

  return {
    ...toSummary(session),
    workspaceId: session.sessionAssociation.workspaceId,
    taskId: session.sessionAssociation.taskId,
    role: session.sessionAssociation.role,
  };
}

/**
 * A summary shows the Background style only while the live state of its session is known. While
 * the live state is unknown, the running session keeps the plain Running style.
 */
export const observeAgentSessionSummaries = (
  readModel: SessionReadModelLoadStates,
  summaries: AgentSessionSummary[],
): AgentSessionSummary[] => {
  const unobserved = (summary: AgentSessionSummary): boolean =>
    summary.waitingOnBackground &&
    !isAgentSessionLiveStateObserved(
      sessionReadModelForRunner(readModel, summary.runnerId),
      summary,
    );
  // The input keeps its identity when nothing changes, so selectors do not render again. The
  // common case allocates nothing.
  if (!summaries.some(unobserved)) return summaries;
  return summaries.map((summary) =>
    unobserved(summary) ? { ...summary, waitingOnBackground: false } : summary,
  );
};

const sortNewestFirst = (sessions: AgentSessionState[]): AgentSessionState[] => {
  if (sessions.length <= 1) {
    return sessions;
  }
  const startedAtBySession = new Map<AgentSessionState, number>();
  for (const session of sessions) {
    startedAtBySession.set(session, Date.parse(session.startedAt));
  }
  return sessions.sort((left, right) => {
    const leftMs = startedAtBySession.get(left) ?? Number.NaN;
    const rightMs = startedAtBySession.get(right) ?? Number.NaN;
    if (leftMs > rightMs) return -1;
    if (leftMs < rightMs) return 1;
    return 0;
  });
};

const sameTaskSummary = (
  left: AgentSessionSummary | undefined,
  right: AgentSessionSummary,
): boolean =>
  sameSummary(left, right) &&
  left?.workspaceId === right.workspaceId &&
  left?.taskId === right.taskId &&
  left?.role === right.role;

const toSummary = (session: AgentActivitySnapshotSource): RepositoryAgentSessionSummary => {
  const summary: RepositoryAgentSessionSummary = {
    ...toAgentSessionIdentity(session),
    startedAt: session.startedAt,
    selectedModel: session.selectedModel,
    activityState: getAgentSessionActivityStateFromSession(session),
    waitingOnBackground: isAgentSessionWaitingOnBackgroundState(session),
    statusUnavailableReason: session.statusUnavailableReason,
    livePresence: session.livePresence,
    pendingApprovalCount: session.pendingApprovals.length,
    pendingQuestionCount: session.pendingQuestions.length,
  };
  if (session.runtimeProfileId !== undefined) {
    summary.runtimeProfileId = session.runtimeProfileId;
  }
  if (session.title) summary.title = session.title;
  if (session.mcpServerOverrides) summary.mcpServerOverrides = session.mcpServerOverrides;
  return summary;
};

const sameSummary = (
  left: RepositoryAgentSessionSummary | undefined,
  right: RepositoryAgentSessionSummary,
): boolean =>
  left !== undefined &&
  left.title === right.title &&
  left.activityState === right.activityState &&
  left.waitingOnBackground === right.waitingOnBackground &&
  left.statusUnavailableReason === right.statusUnavailableReason &&
  left.livePresence === right.livePresence &&
  (left.startedAt === right.startedAt ||
    Date.parse(left.startedAt) === Date.parse(right.startedAt)) &&
  left.workingDirectory === right.workingDirectory &&
  left.runtimeProfileId === right.runtimeProfileId &&
  left.selectedModel === right.selectedModel &&
  sameSessionMcpOverrides(left.mcpServerOverrides, right.mcpServerOverrides) &&
  left.pendingApprovalCount === right.pendingApprovalCount &&
  left.pendingQuestionCount === right.pendingQuestionCount;

const reuseArray = <T>(previous: T[], next: T[]): T[] => {
  if (previous.length !== next.length) {
    return next;
  }
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) {
      return next;
    }
  }
  return previous;
};

const createActivitySnapshot = (
  workspaceId: string | null,
  sessions: AgentSessionSummary[],
  repositorySessions: RepositoryAgentSessionSummary[] = [],
  pendingInputSessions: AgentSessionPendingInputSummary[] = [],
): AgentActivitySessionsSnapshot => ({
  workspaceId,
  sessions,
  repositorySessions,
  pendingInputSessions,
});

const pendingInputCounts = (
  sessions: AgentSessionState[],
  previous: AgentSessionPendingInputSummary[],
): AgentSessionPendingInputSummary[] => {
  const previousByIdentity = new Map(
    previous.map((summary) => [agentSessionIdentityKey(summary), summary]),
  );
  const next = sessions.flatMap((session): AgentSessionPendingInputSummary[] => {
    const pendingApprovalCount = session.pendingApprovals.length;
    const pendingQuestionCount = session.pendingQuestions.length;
    if (pendingApprovalCount + pendingQuestionCount === 0) return [];
    const prior = previousByIdentity.get(agentSessionIdentityKey(session));
    if (
      prior?.pendingApprovalCount === pendingApprovalCount &&
      prior.pendingQuestionCount === pendingQuestionCount
    )
      return [prior];
    return [{ ...toAgentSessionIdentity(session), pendingApprovalCount, pendingQuestionCount }];
  });
  return reuseArray(previous, next);
};

const repositoryActivitySummaries = (
  sessions: AgentSessionState[],
  previous: RepositoryAgentSessionSummary[],
): RepositoryAgentSessionSummary[] => {
  const previousByIdentity = new Map(
    previous.map((session) => [agentSessionIdentityKey(session), session]),
  );
  const next = sessions.flatMap((session): RepositoryAgentSessionSummary[] => {
    if (
      session.sessionAssociation.kind !== "repository" ||
      session.sideChatId !== undefined ||
      session.liveParentExternalSessionId !== undefined
    )
      return [];
    const summary = toSummary(session);
    const prior = previousByIdentity.get(agentSessionIdentityKey(session));
    if (sameSummary(prior, summary) && prior) return [prior];
    return [summary];
  });
  return reuseArray(previous, next);
};
