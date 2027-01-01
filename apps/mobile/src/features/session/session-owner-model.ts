import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import type {
  AgentSessionAssociation,
  AgentSessionScope,
  WorkspaceSession,
} from "@openducktor/contracts";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentSessionReadModelLoadState } from "@openducktor/frontend-core/types/agent-session-read-model";
import {
  findChatRecord,
  type PendingOwnerResolution,
} from "@/features/work-owner/work-owner-model";
import { sessionParams, type WorkOwnerParams } from "@/navigation/routes";
import type { SessionOwner, SessionTarget } from "./session-target";

/** A query result as the resolver needs it. */
export type RecordsRead = {
  data: readonly WorkspaceSession[] | undefined;
  error: string | null;
  isPending: boolean;
};

export type SessionOwnerResolution =
  | PendingOwnerResolution
  | {
      status: "ready";
      owner: SessionOwner;
      sessionAssociation: AgentSessionAssociation;
      sessionScope: AgentSessionScope | null;
    };

const UNBOUND: AgentSessionAssociation = Object.freeze({ kind: "unbound" });
const NO_OWNER: SessionOwnerResolution = {
  status: "ready",
  owner: { kind: "none" },
  sessionAssociation: UNBOUND,
  sessionScope: null,
};

// A resolution stays the same object while its chat record or task association does. Query
// results keep unchanged records, so an update of another chat does not render this session again.
const chatResolutions = new WeakMap<WorkspaceSession, SessionOwnerResolution>();
const taskResolutions = new WeakMap<AgentSessionAssociation, SessionOwnerResolution>();

// A chat record belongs to the chat list of one workspace, so the record alone keys its resolution.
const chatOwner = (record: WorkspaceSession, workspaceId: string): SessionOwnerResolution => {
  let resolution = chatResolutions.get(record);
  if (!resolution) {
    const scope = { kind: "repository", workspaceId } as const;
    resolution = {
      status: "ready",
      owner: { kind: "chat", record },
      sessionAssociation: scope,
      sessionScope: scope,
    };
    chatResolutions.set(record, resolution);
  }
  return resolution;
};

const taskOwner = (
  association: Extract<AgentSessionAssociation, { kind: "workflow" }>,
): SessionOwnerResolution => {
  let resolution = taskResolutions.get(association);
  if (!resolution) {
    resolution = {
      status: "ready",
      owner: { kind: "task", taskId: association.taskId, role: association.role },
      sessionAssociation: association,
      sessionScope: {
        kind: "workflow",
        workspaceId: association.workspaceId,
        taskId: association.taskId,
        role: association.role,
      },
    };
    taskResolutions.set(association, resolution);
  }
  return resolution;
};

const loadFailed = (message: string): SessionOwnerResolution => ({
  status: "error",
  title: "Sessions could not load",
  message,
  canRetry: true,
});

/**
 * Finds the task or chat that owns a session. A task session names its task in the session
 * store. A chat is the saved Workspace Session whose runtime session matches. A Read-only
 * Session View of a Subagent can have no owner.
 */
export const resolveSessionOwner = ({
  identity,
  workspaceId,
  readOnly,
  association,
  readModelLoadState,
  activeChats,
  archivedChats,
}: {
  identity: AgentSessionIdentity;
  /** The workspace whose chats the lists hold. */
  workspaceId: string;
  readOnly: boolean;
  /** The association that the session store holds, or null when the store has no session. */
  association: AgentSessionAssociation | null;
  readModelLoadState: AgentSessionReadModelLoadState;
  activeChats: RecordsRead;
  /** Read only when the active chats do not hold the session. */
  archivedChats: RecordsRead;
}): SessionOwnerResolution => {
  if (association?.kind === "workflow") return taskOwner(association);
  if (readOnly) return NO_OWNER;
  const activeRecord = findChatRecord(activeChats.data, identity);
  if (activeRecord) return chatOwner(activeRecord, workspaceId);
  if (activeChats.error) {
    return loadFailed(activeChats.error);
  }
  if (activeChats.isPending) return { status: "loading", label: "Loading session" };
  const archivedRecord = findChatRecord(archivedChats.data, identity);
  if (archivedRecord) return chatOwner(archivedRecord, workspaceId);
  if (archivedChats.error) {
    return loadFailed(archivedChats.error);
  }
  if (archivedChats.isPending || readModelLoadState.kind === "loading") {
    return { status: "loading", label: "Loading session" };
  }
  if (readModelLoadState.kind === "failed") {
    return loadFailed(readModelLoadState.message);
  }
  if (association?.kind === "repository") {
    return {
      status: "error",
      title: "This session is not saved",
      message: "The host has no saved record of this session. Open it again from Sessions.",
      canRetry: false,
    };
  }
  return {
    status: "error",
    title: "Session not found",
    message:
      "The host does not list this session for the workspace. It may have been removed. Open the session again from its task or from Sessions.",
    canRetry: true,
  };
};

/** The fields of an owner that its work views need. */
export type WorkOwnerSource = { kind: "task"; taskId: string } | { kind: "chat" | "none" };

/** The work views of the owner. A chat names its runtime session; a task names the task. */
export const workOwnerParamsFor = (
  workspaceId: string,
  owner: WorkOwnerSource,
  identity: AgentSessionIdentity,
): WorkOwnerParams | null => {
  if (owner.kind === "task") return { workspaceId, taskId: owner.taskId };
  if (owner.kind === "chat") return sessionParams(workspaceId, identity);
  return null;
};

/** Side chats do not occur in the ordinary chat lists or task history tabs. */
export function sideChatSessionTarget(parent: SessionTarget, row: SideChatRow): SessionTarget {
  const { sideChat, identity, runtimeProfileId } = row;
  const { workspaceId } = parent.workspace;
  const link = sideChat.parent;
  const resolution =
    sideChat.kind === "workspace_session"
      ? chatOwner(sideChat.record, workspaceId)
      : link.kind === "task_session"
        ? taskOwner({ kind: "workflow", workspaceId, taskId: link.taskId, role: link.role })
        : null;
  if (!resolution || resolution.status !== "ready")
    throw new Error("The side chat has no matching session owner.");
  return {
    workspace: parent.workspace,
    checkout: parent.checkout,
    worktreeUnavailable: parent.worktreeUnavailable,
    identity,
    runtimeProfileId,
    sessionKey: agentSessionIdentityKey(identity),
    sideChat,
    readOnly: sideChat.readOnly,
    owner: resolution.owner,
    sessionAssociation: resolution.sessionAssociation,
    sessionScope: resolution.sessionScope,
    workOwner: parent.workOwner,
    transferRoot: parent.transferRoot ?? parent.owner,
  };
}

export function subagentSessionTarget(
  parent: SessionTarget,
  target: AgentSessionTranscriptTarget,
): SessionTarget {
  const { sessionScope, runtimeProfileId, ...identity } = target;
  return {
    workspace: parent.workspace,
    checkout: parent.checkout,
    identity,
    runtimeProfileId,
    sessionKey: agentSessionIdentityKey(identity),
    readOnly: true,
    owner: { kind: "none" },
    sessionAssociation: UNBOUND,
    sessionScope: sessionScope ?? null,
    workOwner: parent.workOwner,
    transferRoot: parent.transferRoot ?? parent.owner,
  };
}
