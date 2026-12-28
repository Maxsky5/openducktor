import {
  resolveCodexEffectivePolicy,
  type AgentRoleDefinition,
  type SettingsSnapshot,
} from "@openducktor/contracts";

import type {
  AgentSessionRuntimePolicy,
  AgentSessionScope,
  PolicyBoundSessionRef,
  RuntimeKind,
} from "@openducktor/core";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { toRuntimeSessionRefWithPolicy } from "./session-runtime-ref";
import { resolveSessionRuntimeScope } from "./session-runtime-scope";

type RuntimeSessionContextSource = {
  identity: AgentSessionIdentity;
  selectedModel: AgentSessionState["selectedModel"];
  sessionAssociation: AgentSessionState["sessionAssociation"];
};

export type LoadSettingsSnapshotForRuntimePolicy = () => Promise<SettingsSnapshot>;
/** The catalog role of a session: a moved task can keep sessions of a role that it no longer binds. */
export type SessionPolicyRole = Pick<AgentRoleDefinition, "id" | "workspaceAccess">;
export type LoadWorkflowRoleForRuntimePolicy = (
  taskId: string,
  roleId: string,
) => Promise<SessionPolicyRole>;

export const resolveSettingsIndependentAgentSessionRuntimePolicy = (
  runtimeKind: RuntimeKind,
): AgentSessionRuntimePolicy | null => {
  // Only the Codex policy reads settings. Every other runtime policy is its kind alone.
  return runtimeKind === "codex" ? null : { kind: runtimeKind };
};

export const resolveAgentSessionRuntimePolicy = async ({
  runtimeKind,
  sessionScope,
  loadSettingsSnapshot,
  loadWorkflowRole,
}: {
  runtimeKind: RuntimeKind;
  sessionScope?: AgentSessionScope | null;
  loadSettingsSnapshot: LoadSettingsSnapshotForRuntimePolicy;
  loadWorkflowRole?: LoadWorkflowRoleForRuntimePolicy | undefined;
}): Promise<AgentSessionRuntimePolicy> => {
  const settingsIndependentPolicy =
    resolveSettingsIndependentAgentSessionRuntimePolicy(runtimeKind);
  if (settingsIndependentPolicy) {
    return settingsIndependentPolicy;
  }
  if (sessionScope?.kind === "workflow" && !loadWorkflowRole)
    throw new Error(
      `Load workflow metadata for task "${sessionScope.taskId}" before resolving its runtime policy.`,
    );
  const [snapshot, workflowRole] = await Promise.all([
    loadSettingsSnapshot(),
    sessionScope?.kind === "workflow" && loadWorkflowRole
      ? loadWorkflowRole(sessionScope.taskId, sessionScope.role)
      : undefined,
  ]);
  return resolveCodexSessionRuntimePolicy({ sessionScope, snapshot, workflowRole });
};

export const resolveCodexSessionRuntimePolicy = ({
  sessionScope,
  snapshot,
  workflowRole,
}: {
  sessionScope?: AgentSessionScope | null | undefined;
  snapshot: SettingsSnapshot;
  workflowRole?: SessionPolicyRole | undefined;
}): AgentSessionRuntimePolicy => {
  const role = sessionScope?.kind === "workflow" ? sessionScope.role : null;
  if (role !== null && workflowRole?.id !== role)
    throw new Error(
      `Workflow role "${role}" is unavailable. Reload the task metadata before opening this session.`,
    );
  const resolution = resolveCodexEffectivePolicy(
    snapshot.agentRuntimes.codex,
    role,
    workflowRole?.workspaceAccess === "write",
  );
  if (!resolution.ok) throw new Error(resolution.problem);
  return { kind: "codex", policy: resolution.policy };
};

export const resolveRuntimeSessionContextRef = async (
  workspaceId: string,
  session: RuntimeSessionContextSource,
  loadSettingsSnapshot: LoadSettingsSnapshotForRuntimePolicy,
  loadWorkflowRole?: LoadWorkflowRoleForRuntimePolicy,
): Promise<PolicyBoundSessionRef> => {
  const sessionScope = resolveSessionRuntimeScope(session.sessionAssociation);
  const runtimePolicy = await resolveAgentSessionRuntimePolicy({
    runtimeKind: session.identity.runtimeKind,
    sessionScope,
    loadSettingsSnapshot,
    loadWorkflowRole,
  });
  const sessionRef = toRuntimeSessionRefWithPolicy(
    workspaceId,
    { ...session.identity, selectedModel: session.selectedModel },
    runtimePolicy,
  );
  return sessionScope ? { ...sessionRef, sessionScope } : sessionRef;
};
