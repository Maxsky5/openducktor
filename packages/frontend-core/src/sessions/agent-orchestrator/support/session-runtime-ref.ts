import type { RepoRuntimeRef, RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type {
  AgentSessionRuntimePolicy,
  AgentSessionRef,
  AgentSessionScope,
  PolicyBoundSessionRef,
  SessionRef,
} from "@openducktor/core";
import {
  requireRepoRuntimeRef,
  requireSessionWorkingDirectory,
  toAgentRuntimePolicyBinding,
} from "@openducktor/core";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import type { WorkspaceCheckoutRef } from "../../../workspaces/workspace-runner";

type RuntimeSessionContextSource = Pick<
  AgentSessionState,
  | "runnerId"
  | "externalSessionId"
  | "runtimeKind"
  | "runtimeProfileId"
  | "workingDirectory"
  | "sessionAssociation"
> & {
  selectedModel?: AgentSessionState["selectedModel"];
};

export const toRuntimeWorkingDirectoryRef = ({
  runnerId,
  workspaceId,
  runtimeKind,
  runtimeProfileId,
  workingDirectory,
  action,
}: {
  runnerId: AgentSessionIdentity["runnerId"];
  workspaceId: string;
  runtimeKind: AgentSessionIdentity["runtimeKind"];
  runtimeProfileId?: RuntimeProfileId | undefined;
  workingDirectory: AgentSessionIdentity["workingDirectory"];
  action: string;
}): RuntimeCatalogRef => {
  const rawRef: RepoRuntimeRef = {
    runnerId,
    workspaceId,
    runtimeKind,
  };
  const runtimeRef = requireRepoRuntimeRef(rawRef, action);
  const result: RuntimeCatalogRef = {
    ...runtimeRef,
    workingDirectory: requireSessionWorkingDirectory(workingDirectory, action),
  };
  if (runtimeProfileId !== undefined) {
    result.runtimeProfileId = runtimeProfileId;
  }
  return result;
};

/**
 * The runtime catalog reference of a runtime profile in a checkout. Its folder is the repository
 * folder, or another folder of the checkout that the caller names.
 */
export const checkoutRuntimeRef = (
  checkout: WorkspaceCheckoutRef,
  {
    runtimeKind,
    runtimeProfileId,
    workingDirectory = checkout.repoPath,
  }: {
    runtimeKind: RuntimeKind;
    runtimeProfileId?: RuntimeProfileId | null | undefined;
    workingDirectory?: string;
  },
): RuntimeCatalogRef => {
  const ref: RuntimeCatalogRef = {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    runtimeKind,
    workingDirectory,
  };
  if (runtimeProfileId) ref.runtimeProfileId = runtimeProfileId;
  return ref;
};

export const toRuntimeSessionRef = (
  workspaceId: string,
  session: AgentSessionIdentity & { runtimeProfileId?: RuntimeProfileId | undefined },
): SessionRef => {
  return {
    ...toRuntimeWorkingDirectoryRef({
      runnerId: session.runnerId,
      workspaceId,
      runtimeKind: session.runtimeKind,
      runtimeProfileId: session.runtimeProfileId,
      workingDirectory: session.workingDirectory,
      action: `reach session '${session.externalSessionId}'`,
    }),
    externalSessionId: session.externalSessionId,
  };
};

export const requireBoundSessionAssociation = (
  session: RuntimeSessionContextSource,
  action: string,
): AgentSessionScope => {
  const association = requireSessionAssociation(session, action);
  if (association.kind === "unbound") {
    throw new Error(
      `Cannot ${action} for unbound session '${session.externalSessionId}'; repository or workflow context is required.`,
    );
  }
  return association;
};

export const requireSessionAssociation = (
  session: RuntimeSessionContextSource,
  action: string,
): RuntimeSessionContextSource["sessionAssociation"] => {
  const association = session.sessionAssociation;
  if (!association) {
    throw new Error(
      `Cannot ${action} for session '${session.externalSessionId}' because its association is missing.`,
    );
  }
  return association;
};

export const toBoundRuntimeSessionRef = (
  workspaceId: string,
  session: RuntimeSessionContextSource,
  action: string,
): AgentSessionRef & { sessionScope: Exclude<AgentSessionRef["sessionScope"], undefined> } => {
  const association = requireBoundSessionAssociation(session, action);
  return {
    ...toRuntimeSessionRef(workspaceId, session),
    sessionScope: association,
  };
};

export const toRuntimeSessionRefWithPolicy = (
  workspaceId: string,
  session: AgentSessionIdentity & {
    runtimeProfileId?: RuntimeProfileId | undefined;
    selectedModel?: AgentSessionState["selectedModel"];
  },
  runtimePolicy: AgentSessionRuntimePolicy,
): PolicyBoundSessionRef => {
  const sessionRef: PolicyBoundSessionRef = {
    ...toRuntimeSessionRef(workspaceId, session),
    ...toAgentRuntimePolicyBinding({ runtimeKind: session.runtimeKind, runtimePolicy }),
  };
  if (session.selectedModel) {
    sessionRef.model = session.selectedModel;
  }
  return sessionRef;
};
