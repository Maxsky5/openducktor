import type { RuntimeDescriptor, RuntimeProfileId } from "@openducktor/contracts";
import type {
  AgentSessionRuntimePolicy,
  PolicyBoundSessionRef,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { findRuntimeDefinition, runtimeSupportsCapability } from "../../../lib/agent-runtime";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { toRuntimeSessionRefWithPolicy } from "./session-runtime-ref";
import { resolveSessionRuntimeScope } from "./session-runtime-scope";

export type SessionRuntimeDataTarget = {
  identity: AgentSessionIdentity;
  runtimeProfileId?: RuntimeProfileId | undefined;
  selectedModel: AgentSessionState["selectedModel"];
  sessionAssociation: AgentSessionState["sessionAssociation"];
};

export type SessionRuntimeDataRefs =
  | { kind: "none" }
  | { kind: "unavailable"; error: string }
  | {
      kind: "available";
      catalogRef: RuntimeWorkingDirectoryRef;
      todosRef: PolicyBoundSessionRef | null;
    };

export type ResolveSessionRuntimeDataRefsInput = {
  workspaceId: string | null;
  selectedSession: SessionRuntimeDataTarget | null;
  runtimePolicy: AgentSessionRuntimePolicy | null;
  runtimeDefinitions: RuntimeDescriptor[];
};

const emptySessionRuntimeDataRefs: SessionRuntimeDataRefs = Object.freeze({
  kind: "none",
});

const runtimeSupportsTodos = (
  runtimeDefinitions: RuntimeDescriptor[],
  selectedSessionIdentity: AgentSessionIdentity,
): boolean => {
  const runtimeDefinition = findRuntimeDefinition(
    runtimeDefinitions,
    selectedSessionIdentity.runtimeKind,
  );
  return runtimeDefinition
    ? runtimeSupportsCapability(runtimeDefinition, "optionalSurfaces.supportsTodos")
    : false;
};

export const resolveSessionRuntimeDataRefs = ({
  workspaceId,
  selectedSession,
  runtimePolicy,
  runtimeDefinitions,
}: ResolveSessionRuntimeDataRefsInput): SessionRuntimeDataRefs => {
  if (!selectedSession) {
    return emptySessionRuntimeDataRefs;
  }

  if (!workspaceId) {
    return {
      kind: "unavailable",
      error: "A workspace is required to read selected session runtime data.",
    };
  }

  const runtimeProfileId =
    selectedSession.runtimeProfileId ?? selectedSession.selectedModel?.runtimeProfileId;
  const catalogRef: RuntimeCatalogRef = {
    runnerId: selectedSession.identity.runnerId,
    workspaceId,
    runtimeKind: selectedSession.identity.runtimeKind,
    workingDirectory: selectedSession.identity.workingDirectory,
  };
  if (runtimeProfileId !== undefined) {
    catalogRef.runtimeProfileId = runtimeProfileId;
  }

  if (!runtimeSupportsTodos(runtimeDefinitions, selectedSession.identity)) {
    return {
      kind: "available",
      catalogRef,
      todosRef: null,
    };
  }

  if (!runtimePolicy) {
    return {
      kind: "available",
      catalogRef,
      todosRef: null,
    };
  }

  const sessionForTodos: AgentSessionIdentity & {
    runtimeProfileId?: RuntimeProfileId | undefined;
    selectedModel?: AgentSessionState["selectedModel"];
  } = {
    ...selectedSession.identity,
    selectedModel: selectedSession.selectedModel,
  };
  if (runtimeProfileId !== undefined) {
    sessionForTodos.runtimeProfileId = runtimeProfileId;
  }
  const todosRef = toRuntimeSessionRefWithPolicy(workspaceId, sessionForTodos, runtimePolicy);
  const sessionScope = resolveSessionRuntimeScope(selectedSession.sessionAssociation);
  return {
    kind: "available",
    catalogRef,
    todosRef: sessionScope ? { ...todosRef, sessionScope } : todosRef,
  };
};
