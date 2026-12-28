import { isAgentSessionActivityActive } from "../../lib/agent-session-activity-state";
import { toAgentSessionIdentity } from "../../lib/agent-session-identity";
import type { AgentSessionSummary } from "../../sessions/agent-sessions-store";
import type { AgentSessionIdentity, AgentSessionState } from "../../types/agent-orchestrator";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";

export type KanbanTaskActivityState = "idle" | "active" | "waiting_input";

export type ActiveTaskSessionContext = {
  role: AgentRole;
};

export type ActiveTaskSessionContextByTaskId = Map<string, ActiveTaskSessionContext>;

export type KanbanTaskSession = AgentSessionIdentity &
  Pick<AgentSessionSummary, "role" | "statusUnavailableReason" | "activityState"> & {
    startedAt?: AgentSessionState["startedAt"];
    /** The running session waits on background tasks. Only its style changes. */
    waitingOnBackground?: boolean;
  };

export const toKanbanTaskSession = (session: AgentSessionSummary): KanbanTaskSession => ({
  ...toAgentSessionIdentity(session),
  role: session.role,
  startedAt: session.startedAt,
  activityState: session.activityState,
  waitingOnBackground: session.waitingOnBackground,
  statusUnavailableReason: session.statusUnavailableReason,
});

export const isKanbanActiveTaskSession = (session: AgentSessionSummary): boolean =>
  isAgentSessionActivityActive(session.activityState, session.statusUnavailableReason);

export const toKanbanTaskActivityState = (
  taskSessions: Array<Pick<KanbanTaskSession, "activityState" | "statusUnavailableReason">> = [],
): KanbanTaskActivityState => {
  if (taskSessions.some((session) => session.activityState === "waiting_input"))
    return "waiting_input";
  return taskSessions.some((session) =>
    isAgentSessionActivityActive(session.activityState, session.statusUnavailableReason),
  )
    ? "active"
    : "idle";
};
