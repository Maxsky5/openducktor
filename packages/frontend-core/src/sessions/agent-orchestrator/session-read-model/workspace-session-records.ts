import { resolveRuntimeProfileId, type WorkspaceSession } from "@openducktor/contracts";
import {
  editAgentSessionCollection,
  getAgentSession,
  type AgentSessionCollection,
} from "../../agent-session-collection";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import type { AgentSessionTransientFault } from "../../../types/agent-session-transient-fault";
import { agentSessionRefKey } from "@openducktor/core";
import { settleUnverifiedSessionHistory } from "../history/session-history-freshness";
import { createSessionMessagesState } from "../support/messages";
import { resetSessionLiveStateForSnapshot } from "./agent-session-live-projection";

export const workspaceSessionIdentity = (record: WorkspaceSession): AgentSessionIdentity | null =>
  record.externalSessionId === null
    ? null
    : {
        runnerId: record.runnerId,
        runtimeKind: record.runtimeKind,
        externalSessionId: record.externalSessionId,
        workingDirectory: record.executionTarget.workingDirectory,
      };

export const workspaceSessionTitle = (
  record: WorkspaceSession,
  /** The title that its start showed, until the session gets one. */
  startupTitle?: string | null,
): string => record.manualTitle ?? record.generatedTitle ?? startupTitle ?? "Untitled session";

export const workspaceSessionTargetFaultKey = (
  workspaceId: string,
  identity: AgentSessionIdentity,
): string => `workspace-target:${agentSessionRefKey({ workspaceId, ...identity })}`;

const nativeSessionKey = ({
  runnerId,
  runtimeKind,
  externalSessionId,
}: Pick<AgentSessionIdentity, "runnerId" | "runtimeKind" | "externalSessionId">): string =>
  `${runnerId}|${runtimeKind}|${externalSessionId}`;

/** Groups the live sessions by runner, runtime kind, and native ID, in the collection order. */
const presentSessionsByNativeKey = (
  collection: AgentSessionCollection,
): ReadonlyMap<string, readonly AgentSessionState[]> => {
  const sessionsByKey = new Map<string, AgentSessionState[]>();
  for (const session of collection.values()) {
    if (session.livePresence !== "present") continue;
    const key = nativeSessionKey(session);
    const sessions = sessionsByKey.get(key);
    if (sessions) sessions.push(session);
    else sessionsByKey.set(key, [session]);
  }
  return sessionsByKey;
};

export const reconcileWorkspaceSessionTargetFaults = (
  current: ReadonlyMap<string, AgentSessionTransientFault>,
  collection: AgentSessionCollection,
  records: readonly WorkspaceSession[],
  workspaceId: string,
): ReadonlyMap<string, AgentSessionTransientFault> => {
  const next = new Map([...current].filter(([, fault]) => fault.source !== "workspace-target"));
  const presentSessions = presentSessionsByNativeKey(collection);
  for (const record of records) {
    const identity = workspaceSessionIdentity(record);
    if (!identity) continue;
    const wrongDirectory = presentSessions
      .get(nativeSessionKey(identity))
      ?.find((entry) => entry.workingDirectory !== identity.workingDirectory);
    if (wrongDirectory)
      next.set(workspaceSessionTargetFaultKey(workspaceId, identity), {
        source: "workspace-target",
        message: `Runtime session directory '${wrongDirectory.workingDirectory}' does not match stored target '${identity.workingDirectory}'.`,
      });
  }
  if (
    next.size === current.size &&
    [...next].every(([key, fault]) => {
      const previous = current.get(key);
      return previous?.message === fault.message && previous.source === fault.source;
    })
  )
    return current;
  return next;
};

export const projectWorkspaceSessionRecord = (
  projected: AgentSessionCollection,
  record: WorkspaceSession,
  workspaceId: string,
  previous: AgentSessionCollection = projected,
): AgentSessionState | null => {
  const identity = workspaceSessionIdentity(record);
  if (!identity) return null;
  const current = getAgentSession(projected, identity);
  const prior = current || previous === projected ? null : getAgentSession(previous, identity);
  let session: AgentSessionState;
  if (current) {
    session = current;
  } else if (prior) {
    // The live projection drops a chat that its snapshot omits. The record keeps the chat, which then
    // settles as an omitted task session does.
    session = resetSessionLiveStateForSnapshot(
      settleUnverifiedSessionHistory(prior, undefined),
      false,
    );
  } else {
    session = {
      ...identity,
      sessionAssociation: { kind: "repository", workspaceId },
      status: "idle",
      livePresence: "unobserved",
      startedAt: new Date(record.createdAt).toISOString(),
      historyLoadState: "not_requested",
      messages: createSessionMessagesState(identity.externalSessionId),
      runtimeStatusMessage: null,
      contextUsage: null,
      pendingApprovals: [],
      pendingQuestions: [],
      selectedModel: null,
    };
  }
  const runtimeProfileId = resolveRuntimeProfileId(record.runtimeKind, record.runtimeProfileId);
  return {
    ...session,
    workspaceSessionId: record.id,
    runtimeProfileId,
    sessionAssociation:
      session.sessionAssociation.kind === "repository" &&
      session.sessionAssociation.workspaceId === workspaceId
        ? session.sessionAssociation
        : { kind: "repository", workspaceId },
    title: workspaceSessionTitle(record),
    selectedModel: session.modelUpdatePending
      ? session.selectedModel
      : (record.selectedModel ?? session.selectedModel),
  };
};

export const applyWorkspaceSessionRecords = (
  projected: AgentSessionCollection,
  records: readonly WorkspaceSession[],
  workspaceId: string,
  previous: AgentSessionCollection = projected,
): AgentSessionCollection =>
  editAgentSessionCollection(projected, (draft) => {
    // A round trip can reuse the same native ID and directory with a longer transcript.
    const runners = new Map(records.map((record) => [record.id, record.runnerId]));
    for (const session of projected.values()) {
      if (
        !session.workspaceSessionId ||
        session.sessionAssociation.kind !== "repository" ||
        session.sessionAssociation.workspaceId !== workspaceId
      )
        continue;
      const owner = runners.get(session.workspaceSessionId);
      if (owner && owner !== session.runnerId) draft.remove(session);
    }
    for (const record of records) {
      const session = projectWorkspaceSessionRecord(projected, record, workspaceId, previous);
      if (session) draft.replace(session);
    }
  });
