import { compareAgentSessionRecency } from "@openducktor/frontend-core/lib/agent-session-options";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentSessionReadModelLoadState } from "@openducktor/frontend-core/types/agent-session-read-model";
import {
  type AgentStudioRouteSessionResolution,
  resolveAgentStudioRouteSession,
} from "./agents-page-selection";
import {
  AGENT_STUDIO_QUERY_KEYS,
  type AgentStudioQueryUpdate,
} from "./query-sync/agent-studio-navigation";
import {
  type AgentStudioSelectionState,
  agentStudioSelectionQueryKey,
  agentStudioSelectionSessionExternalId,
  createAgentStudioRouteSelectionState,
} from "./shell/agent-studio-selection-state";
import type {
  WorkflowRoleId as AgentRole,
  ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";

type AgentStudioNavigationViewSelection = {
  taskId: string;
  selectedTask: TaskCard | null;
  sessionsForTask: AgentSessionSummary[];
  sessionExternalId: string | null;
  sessionIdentity: AgentSessionIdentity | null;
  role: AgentRole | null;
  hasExplicitRoleSelection: boolean;
  keepExplicitRoleSessionless: boolean;
};

export type AgentStudioNavigationState = {
  routeSessionResolution: AgentStudioRouteSessionResolution;
  view: AgentStudioNavigationViewSelection;
  queryUpdate: AgentStudioQueryUpdate | null;
};

export type ResolveAgentStudioNavigationStateArgs = {
  isWorkspaceRestorePending: boolean;
  isLoadingTasks: boolean;
  sessionReadModelLoadState: AgentSessionReadModelLoadState;
  tasks: TaskCard[];
  sessions: AgentSessionSummary[];
  taskIdParam: string;
  sessionExternalIdParam: string | null;
  roleFromQuery: AgentRole | null;
  selectionState: AgentStudioSelectionState;
};

export const resolveAgentStudioNavigationState = ({
  isWorkspaceRestorePending,
  isLoadingTasks,
  sessionReadModelLoadState,
  tasks,
  sessions,
  taskIdParam,
  sessionExternalIdParam,
  roleFromQuery,
  selectionState,
}: ResolveAgentStudioNavigationStateArgs): AgentStudioNavigationState => {
  const routeSessionResolution = resolveAgentStudioRouteSession({
    isWorkspaceRestorePending,
    isLoadingTasks,
    sessionReadModelLoadState,
    sessions,
    taskId: taskIdParam,
    sessionExternalId: sessionExternalIdParam,
    sessionIdentity:
      selectionState.taskId === taskIdParam &&
      selectionState.sessionIdentity?.externalSessionId === sessionExternalIdParam
        ? selectionState.sessionIdentity
        : null,
  });
  const { taskId } = selectionState;
  const view = resolveNavigationViewSelection({
    routeSessionResolution,
    selectionState,
    selectedTask: taskId ? (tasks.find((task) => task.id === taskId) ?? null) : null,
    sessionsForTask: taskId
      ? sessions.filter((session) => session.taskId === taskId).toSorted(compareAgentSessionRecency)
      : [],
  });
  const queryUpdate = resolveNavigationQueryUpdate({
    isWorkspaceRestorePending,
    taskIdParam,
    sessionExternalIdParam,
    routeSessionResolution,
    roleFromQuery,
    selectionState,
  });

  return { routeSessionResolution, view, queryUpdate };
};

const resolveNavigationViewSelection = ({
  routeSessionResolution,
  selectionState,
  selectedTask,
  sessionsForTask,
}: {
  routeSessionResolution: AgentStudioRouteSessionResolution;
  selectionState: AgentStudioSelectionState;
  selectedTask: TaskCard | null;
  sessionsForTask: AgentSessionSummary[];
}): AgentStudioNavigationViewSelection => {
  const sessionExternalId = agentStudioSelectionSessionExternalId(selectionState);
  const resolvedRouteSessionIdentity =
    routeSessionResolution.kind === "found" &&
    routeSessionResolution.session.taskId === selectionState.taskId &&
    routeSessionResolution.session.externalSessionId === sessionExternalId
      ? toAgentSessionIdentity(routeSessionResolution.session)
      : null;
  return {
    taskId: selectionState.taskId,
    selectedTask,
    sessionsForTask,
    sessionExternalId,
    sessionIdentity: selectionState.sessionIdentity ?? resolvedRouteSessionIdentity,
    role: selectionState.role,
    hasExplicitRoleSelection: selectionState.hasExplicitRoleSelection,
    keepExplicitRoleSessionless: selectionState.keepSessionless && sessionExternalId === null,
  };
};

/** Repairs the role in the address when the route session has another role. */
const resolveNavigationQueryUpdate = ({
  routeSessionResolution,
  selectionState,
  ...route
}: {
  isWorkspaceRestorePending: boolean;
  taskIdParam: string;
  sessionExternalIdParam: string | null;
  roleFromQuery: AgentRole | null;
  routeSessionResolution: AgentStudioRouteSessionResolution;
  selectionState: AgentStudioSelectionState;
}): AgentStudioQueryUpdate | null => {
  if (routeSessionResolution.kind !== "found") return null;
  const { role } = routeSessionResolution.session;
  // A local selection that the address does not show yet writes its own address.
  const isSelectionAheadOfRoute =
    agentStudioSelectionQueryKey(selectionState) !==
    agentStudioSelectionQueryKey(createAgentStudioRouteSelectionState(route));
  if (role === route.roleFromQuery || isSelectionAheadOfRoute) return null;
  return { [AGENT_STUDIO_QUERY_KEYS.agent]: role };
};
