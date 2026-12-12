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
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { createSessionMessagesState } from "./messages";
import { normalizePersistedSelection } from "./models";
import {
  readPersistedSessionRuntimeKind,
  readSelectedModelRuntimeKind,
} from "./session-runtime-kind";
import { isWorkflowAgentSession } from "./workflow-session";

export const toPersistedSessionRecord = (session: AgentSessionState): AgentSessionRecord => {
  if (!isWorkflowAgentSession(session)) {
    throw new Error(`Session '${session.externalSessionId}' is not a workflow session.`);
  }
  const runtimeKind = session.runtimeKind;
  const runtimeProfileId = resolveRuntimeProfileId(
    runtimeKind,
    session.runtimeProfileId ?? session.selectedModel?.runtimeProfileId,
  );
  let selectedModel: AgentSessionRecord["selectedModel"] = null;
  if (session.selectedModel) {
    const modelProfileId =
      session.selectedModel.runtimeProfileId ??
      (runtimeProfileId !== runtimeKind ? runtimeProfileId : undefined);
    selectedModel = {
      runtimeKind: readSelectedModelRuntimeKind(
        `Session '${session.externalSessionId}'`,
        runtimeKind,
        session.selectedModel,
      ),
      providerId: session.selectedModel.providerId,
      modelId: session.selectedModel.modelId,
    };
    if (modelProfileId !== undefined) {
      selectedModel.runtimeProfileId = modelProfileId;
    }
    if (session.selectedModel.variant) {
      selectedModel.variant = session.selectedModel.variant;
    }
    if (session.selectedModel.profileId) {
      selectedModel.profileId = session.selectedModel.profileId;
    }
    if (session.selectedModel.speed) {
      selectedModel.speed = session.selectedModel.speed;
    }
  }

  const record: AgentSessionRecord = {
    externalSessionId: session.externalSessionId,
    role: session.sessionAssociation.role,
    runnerId: session.runnerId,
    startedAt: session.startedAt,
    runtimeKind,
    runtimeProfileId,
    workingDirectory: session.workingDirectory,
    selectedModel,
  };
  if (session.mcpServerOverrides) {
    record.mcpServerOverrides = session.mcpServerOverrides;
  }
  return record;
};

export type PersistedTaskSessionRecord = {
  workspaceId: string;
  taskId: string;
  record: AgentSessionRecord;
};

export const toPersistedSessionIdentity = (record: AgentSessionRecord): AgentSessionIdentity => ({
  runnerId: record.runnerId,
  externalSessionId: record.externalSessionId,
  runtimeKind: readPersistedSessionRuntimeKind(record),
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

  let persistedSelectedModel: AgentSessionState["selectedModel"] = null;
  if (record.selectedModel) {
    const rawSelectedModel: AgentSessionRecord["selectedModel"] = {
      ...record.selectedModel,
      runtimeKind: readSelectedModelRuntimeKind(
        `Persisted session '${identity.externalSessionId}'`,
        identity.runtimeKind,
        record.selectedModel,
      ),
    };
    const modelProfileId =
      record.selectedModel.runtimeProfileId ??
      (runtimeProfileId !== identity.runtimeKind ? runtimeProfileId : undefined);
    if (modelProfileId !== undefined) {
      rawSelectedModel.runtimeProfileId = modelProfileId;
    }
    persistedSelectedModel = normalizePersistedSelection(rawSelectedModel);
  }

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
    contextUsageError: null,
    pendingApprovals: [],
    pendingQuestions: [],
    selectedModel: persistedSelectedModel,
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

  return {
    ...current,
    sessionAssociation: transition.association,
    runtimeKind: persisted.runtimeKind,
    runtimeProfileId: persisted.runtimeProfileId,
    startedAt: persisted.startedAt,
    workingDirectory: persisted.workingDirectory,
    selectedModel: persisted.selectedModel,
    mcpServerOverrides: persisted.mcpServerOverrides,
  };
};
