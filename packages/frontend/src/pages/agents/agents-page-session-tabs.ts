import {
  recordBy,
  resolveSessionContinuationLaunchAction,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import type { AgentSessionCreateOption } from "@/components/features/agents/agent-studio-header.types";
import type { ComboboxGroup, ComboboxOption } from "@/components/ui/combobox";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import {
  type AgentSessionOptionSummary,
  buildRoleSessionSequenceByIdentity,
  compareAgentSessionRecency,
  formatAgentSessionOptionDescription,
  formatAgentSessionOptionLabel,
} from "@openducktor/frontend-core/lib/agent-session-options";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import type { WorkflowStepLiveSession } from "@openducktor/frontend-core/types/agent-workflow";

export type AgentSessionWorkflowSummary = AgentSessionOptionSummary &
  Pick<AgentSessionSummary, "taskId" | "waitingOnBackground">;

const groupSessionsByRole = (sessionsForTask: AgentSessionWorkflowSummary[]) =>
  Object.groupBy(sessionsForTask.toSorted(compareAgentSessionRecency), ({ role }) => role);

export const buildLatestSessionByRoleMap = (
  sessionsForTask: AgentSessionWorkflowSummary[],
): Record<AgentRole, AgentSessionWorkflowSummary | null> => {
  const sessionsByRole = groupSessionsByRole(sessionsForTask);
  return recordBy(Object.keys(sessionsByRole), (role) => sessionsByRole[role]?.[0] ?? null);
};

export const buildLiveSessionByRoleMap = (
  sessionsForTask: AgentSessionWorkflowSummary[],
): Record<AgentRole, WorkflowStepLiveSession> => {
  const latestSessionByRole = buildLatestSessionByRoleMap(sessionsForTask);

  return recordBy(Object.keys(latestSessionByRole), (role) => {
    const latestSession = latestSessionByRole[role];
    if (!latestSession) return "none";
    if (
      latestSession.statusUnavailableReason &&
      latestSession.activityState !== "waiting_input" &&
      latestSession.activityState !== "error"
    )
      return "none";
    return latestSession.activityState;
  });
};

export const buildSessionSelectorGroups = (params: {
  sessionsForTask: AgentSessionWorkflowSummary[];
  roleLabelByRole: Record<AgentRole, string>;
}): ComboboxGroup[] => {
  const groups: ComboboxGroup[] = [];
  const sessionsByRole = groupSessionsByRole(params.sessionsForTask);

  for (const role of Object.keys(params.roleLabelByRole)) {
    const roleSessions = sessionsByRole[role] ?? [];
    if (roleSessions.length === 0) {
      continue;
    }
    const roleSessionNumberByIdentity = buildRoleSessionSequenceByIdentity(roleSessions);
    const roleOptions: ComboboxOption[] = roleSessions.map((session, index) => {
      const sessionIdentity = agentSessionIdentityKey(session);
      return {
        value: sessionIdentity,
        label: formatAgentSessionOptionLabel({
          session,
          sessionNumber: roleSessionNumberByIdentity.get(sessionIdentity) ?? index + 1,
          roleLabelByRole: params.roleLabelByRole,
        }),
        description: formatAgentSessionOptionDescription(session),
        searchKeywords: [role, session.externalSessionId],
      };
    });
    groups.push({
      label: params.roleLabelByRole[role]!,
      options: roleOptions,
    });
  }

  return groups;
};

export const buildSessionCreateOptions = (params: {
  task: TaskCard | null;
  roleEnabledByTask: Record<AgentRole, boolean>;
  roleLabelByRole: Record<AgentRole, string>;
}): AgentSessionCreateOption[] =>
  Object.keys(params.roleEnabledByTask)
    .filter((role) => params.roleEnabledByTask[role])
    .map((role) => {
      const launchActionId = resolveSessionContinuationLaunchAction(role, params.task);
      return {
        id: `${role}:${launchActionId}:message_first`,
        role,
        launchActionId,
        label: `Prepare ${params.roleLabelByRole[role]} session`,
        description: `Open a ${params.roleLabelByRole[role]} composer without sending a kickoff.`,
      };
    });
