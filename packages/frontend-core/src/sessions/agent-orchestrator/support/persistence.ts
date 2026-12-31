import {
  resolveRuntimeProfileId,
  type AgentSessionAssociation,
  type AgentSessionRecord,
} from "@openducktor/contracts";
import {
  describeAgentSessionScope,
  formatWorkflowAgentSessionTitle,
  requireSessionWorkingDirectory,
  resolveAgentSessionAssociationTransition,
} from "@openducktor/core";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { createSessionMessagesState } from "./messages";
import { toRecordSelectedModel } from "./session-runtime-kind";

/** The selected model that the task record of a session stores. */
export const toPersistedSelectedModel = (
  session: AgentSessionState,
): AgentSessionRecord["selectedModel"] =>
  session.selectedModel &&
  toRecordSelectedModel(
    `Session '${session.externalSessionId}'`,
    {
      runtimeKind: session.runtimeKind,
      runtimeProfileId: resolveRuntimeProfileId(
        session.runtimeKind,
        session.runtimeProfileId ?? session.selectedModel.runtimeProfileId,
      ),
    },
    session.selectedModel,
  );

export type PersistedTaskSessionRecord = {
  workspaceId: string;
  taskId: string;
  record: AgentSessionRecord;
};

export const toPersistedSessionIdentity = (record: AgentSessionRecord): AgentSessionIdentity => ({
  runnerId: record.runnerId,
  externalSessionId: record.externalSessionId,
  runtimeKind: record.runtimeKind,
  workingDirectory: requireSessionWorkingDirectory(
    record.workingDirectory,
    `read persisted session '${record.externalSessionId}'`,
  ),
});

export const fromPersistedSessionRecord = ({
  workspaceId,
  taskId,
  record,
}: PersistedTaskSessionRecord): AgentSessionState => {
  const identity = toPersistedSessionIdentity(record);
  const runtimeProfileId = resolveRuntimeProfileId(
    identity.runtimeKind,
    record.runtimeProfileId ?? record.selectedModel?.runtimeProfileId,
  );

  const persistedSelectedModel =
    record.selectedModel &&
    toRecordSelectedModel(
      `Persisted session '${identity.externalSessionId}'`,
      { runtimeKind: identity.runtimeKind, runtimeProfileId },
      record.selectedModel,
    );

  const state: AgentSessionState = {
    runnerId: identity.runnerId,
    externalSessionId: identity.externalSessionId,
    title: formatWorkflowAgentSessionTitle(record.role, taskId),
    sessionAssociation: { kind: "workflow", workspaceId, taskId, role: record.role },
    // Stored records lack live state, so cold reads start idle.
    status: "idle",
    runtimeStatusMessage: null,
    livePresence: "absent",
    startedAt: record.startedAt,
    runtimeKind: identity.runtimeKind,
    runtimeProfileId,
    workingDirectory: identity.workingDirectory,
    historyLoadState: "not_requested",
    messages: createSessionMessagesState(identity.externalSessionId),
    contextUsage: null,
    pendingApprovals: [],
    pendingQuestions: [],
    selectedModel: persistedSelectedModel ?? null,
  };
  if (record.mcpServerOverrides) {
    state.mcpServerOverrides = record.mcpServerOverrides;
  }
  return state;
};

export const toPersistedSessionView = ({
  workspaceId,
  taskId,
  record,
  current,
  associationEvidence,
}: PersistedTaskSessionRecord & {
  current?: AgentSessionState | undefined;
  associationEvidence?: AgentSessionAssociation | undefined;
}): AgentSessionState => {
  const persisted = fromPersistedSessionRecord({ workspaceId, taskId, record });
  const previousAssociation = current?.sessionAssociation ?? associationEvidence;
  if (!previousAssociation) {
    return persisted;
  }
  const previousWorkspaceBinding =
    previousAssociation.kind === "workflow" && previousAssociation.workspaceId !== workspaceId;
  const transition = resolveAgentSessionAssociationTransition(
    previousWorkspaceBinding ? { kind: "unbound" } : previousAssociation,
    persisted.sessionAssociation,
  );
  if (transition.kind === "conflict") {
    throw new Error(
      `Cannot reconcile persisted session '${persisted.externalSessionId}' because its registered ${describeAgentSessionScope(transition.previous)} does not match the incoming ${describeAgentSessionScope(transition.incoming)}.`,
    );
  }
  if (!current) {
    return { ...persisted, sessionAssociation: transition.association };
  }

  // Each change of a task saves its records again. Equal values keep their object, so the readers of
  // a session that did not change stay still.
  return {
    ...current,
    sessionAssociation: replaceEqualDeep(current.sessionAssociation, transition.association),
    runtimeKind: persisted.runtimeKind,
    runtimeProfileId: persisted.runtimeProfileId,
    startedAt: persisted.startedAt,
    workingDirectory: persisted.workingDirectory,
    selectedModel: replaceEqualDeep(current.selectedModel, persisted.selectedModel),
    mcpServerOverrides: replaceEqualDeep(current.mcpServerOverrides, persisted.mcpServerOverrides),
  };
};
