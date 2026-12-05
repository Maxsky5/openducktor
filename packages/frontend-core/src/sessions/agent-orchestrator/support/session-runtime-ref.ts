import type { RepoRuntimeRef, RuntimeProfileId } from "@openducktor/contracts";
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

type RuntimeSessionContextSource = Pick<
  AgentSessionState,
  | "externalSessionId"
  | "runtimeKind"
  | "runtimeProfileId"
  | "workingDirectory"
  | "sessionAssociation"
> & {
  selectedModel?: AgentSessionState["selectedModel"];
};

export const toRuntimeWorkingDirectoryRef = ({
  repoPath,
  runtimeKind,
  runtimeProfileId,
  workingDirectory,
  action,
}: {
  repoPath: string;
  runtimeKind: AgentSessionIdentity["runtimeKind"];
  runtimeProfileId?: RuntimeProfileId | undefined;
  workingDirectory: AgentSessionIdentity["workingDirectory"];
  action: string;
}): RuntimeCatalogRef => {
  const rawRef: RepoRuntimeRef = {
    repoPath,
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

export const toRuntimeSessionRef = (
  repoPath: string,
  session: AgentSessionIdentity & { runtimeProfileId?: RuntimeProfileId | undefined },
): SessionRef => {
  return {
    ...toRuntimeWorkingDirectoryRef({
      repoPath,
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
  repoPath: string,
  session: RuntimeSessionContextSource,
  action: string,
): AgentSessionRef & { sessionScope: Exclude<AgentSessionRef["sessionScope"], undefined> } => {
  const association = requireBoundSessionAssociation(session, action);
  return {
    ...toRuntimeSessionRef(repoPath, session),
    sessionScope: association,
  };
};

export const toRuntimeSessionRefWithPolicy = (
  repoPath: string,
  session: AgentSessionIdentity & {
    runtimeProfileId?: RuntimeProfileId | undefined;
    selectedModel?: AgentSessionState["selectedModel"];
  },
  runtimePolicy: AgentSessionRuntimePolicy,
): PolicyBoundSessionRef => {
  const sessionRef: PolicyBoundSessionRef = {
    ...toRuntimeSessionRef(repoPath, session),
    ...toAgentRuntimePolicyBinding({ runtimeKind: session.runtimeKind, runtimePolicy }),
  };
  if (session.selectedModel) {
    sessionRef.model = session.selectedModel;
  }
  return sessionRef;
};
