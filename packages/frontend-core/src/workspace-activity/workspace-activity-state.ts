import type { AgentSessionLiveSnapshot } from "@openducktor/contracts";
import { liveSessionRootKey } from "@openducktor/core";
import { pendingInputIdentity } from "../lib/pending-input-identity";
import {
  getAgentSessionActivityState,
  isAgentSessionActivityWorking,
  isAgentSessionWaitingOnBackgroundState,
} from "../lib/agent-session-activity-state";
import type { AgentSessionActivityState } from "../types/agent-session-activity";
import type { AgentSessionTranscriptActivityFacts } from "../sessions/agent-orchestrator/session-read-model/agent-session-live-activity";

/**
 * One live session of a workspace, reduced to the facts a tile badge needs.
 *
 * The record keeps no transcript, no message, and no context usage, so the
 * projection cost stays independent of transcript size.
 */
export type WorkspaceActivitySession = AgentSessionTranscriptActivityFacts & {
  pendingApprovals: Readonly<AgentSessionLiveSnapshot["pendingApprovals"]>;
  pendingQuestions: Readonly<AgentSessionLiveSnapshot["pendingQuestions"]>;
  /** Identity key of this session, used as its map key. */
  key: string;
  /** Identity key of the parent session when this session is a subagent. */
  parentKey: string | null;
  executionEpisodeId?: string | undefined;
  /** Why the status of this session is not current, after a failed status read. */
  statusUnavailableReason: string | null;
  backgroundTasks?: AgentSessionLiveSnapshot["backgroundTasks"];
  backgroundResultPending?: true | undefined;
  goal?: AgentSessionLiveSnapshot["goal"];
  /** Small live preview data. This keeps no transcript, messages, or context usage. */
  preview?: Pick<
    AgentSessionLiveSnapshot,
    "ref" | "model" | "title" | "repositoryScope" | "pendingApprovals" | "pendingQuestions"
  >;
};

export type WorkspaceActivityBadges = {
  inputRequired: boolean;
  error: boolean;
  active: boolean;
};

export type WorkspaceActivityState =
  | { kind: "unknown" }
  | ({ kind: "ready"; statusUnavailableReason: string | null } & WorkspaceActivityBadges)
  | { kind: "unavailable"; reason: string };

export const UNKNOWN_WORKSPACE_ACTIVITY: WorkspaceActivityState = { kind: "unknown" };

export const sameWorkspaceActivityState = (
  left: WorkspaceActivityState,
  right: WorkspaceActivityState,
): boolean => {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "unavailable") {
    return right.kind === "unavailable" && left.reason === right.reason;
  }
  if (left.kind === "ready") {
    return (
      right.kind === "ready" &&
      left.inputRequired === right.inputRequired &&
      left.error === right.error &&
      left.active === right.active &&
      left.statusUnavailableReason === right.statusUnavailableReason
    );
  }
  return true;
};

/** The root of a session, by the rule that the host and every client share. */
export const resolveWorkspaceSessionOwnerKey = (
  sessions: ReadonlyMap<string, WorkspaceActivitySession>,
  key: string,
): string =>
  liveSessionRootKey(key, (current) => {
    const parentKey = sessions.get(current)?.parentKey ?? null;
    return parentKey !== null && sessions.has(parentKey) ? parentKey : null;
  });

/**
 * Decide whether a session belongs to an archived chat.
 *
 * A live subagent of an archived chat must not report activity for that chat,
 * so a session is excluded when its own key or any reachable ancestor key is
 * archived.
 */
const isArchivedBranch = (
  sessions: ReadonlyMap<string, WorkspaceActivitySession>,
  archivedSessionKeys: ReadonlySet<string>,
  key: string,
): boolean => {
  let current = key;
  const visited = new Set([key]);
  for (;;) {
    if (archivedSessionKeys.has(current)) {
      return true;
    }
    // The archived keys come from the chat records, so an ancestor is checked
    // even when the live stream no longer reports it. Archiving a chat stops
    // its session, which is when a lingering subagent has no reported parent.
    const parentKey = sessions.get(current)?.parentKey ?? null;
    if (parentKey === null || visited.has(parentKey)) {
      return false;
    }
    visited.add(parentKey);
    current = parentKey;
  }
};

/**
 * Live facts of one reported root session.
 *
 * Subagent pending input counts for the root that owns it,
 * so a sidebar entry shows the attention of its whole conversation.
 */
export type WorkspaceSessionLiveFacts = {
  activityState: AgentSessionActivityState;
  /** The running root session waits on background tasks. Only its style changes. */
  waitingOnBackground: boolean;
  pendingQuestion: boolean;
  pendingPermission: boolean;
  /** Request identities include the owning child and type, so reused IDs stay distinct. */
  pendingInputs: ReadonlySet<string>;
  fault: string | null;
  /** Why the status of the root session is not current, after a failed status read. */
  statusUnavailableReason: string | null;
};

/** A session-scoped observation fault. */
export type WorkspaceSessionFault = {
  message: string;
  /** The current status of the session could not be read, so its live facts can be stale. */
  statusUnavailable: boolean;
};

/** The live state of the sessions that one runner owns in a workspace. */
export type WorkspaceSessionLiveState =
  | { kind: "unknown" }
  | {
      kind: "ready";
      sessions: ReadonlyMap<string, WorkspaceSessionLiveFacts>;
      /** Session faults by identity key, also for a session without live facts. */
      faults: ReadonlyMap<string, WorkspaceSessionFault>;
    }
  | {
      kind: "unavailable";
      reason: string;
      /** The runner is not online, so no stream failed. */
      offline?: true;
      /** Facts known before observation stopped. They can be out of date. */
      sessions: ReadonlyMap<string, WorkspaceSessionLiveFacts>;
      faults: ReadonlyMap<string, WorkspaceSessionFault>;
    };

/** The live state of each runner that has a folder of the workspace, by runner ID. */
export type WorkspaceLiveStates = ReadonlyMap<string, WorkspaceSessionLiveState>;

const UNKNOWN_WORKSPACE_SESSION_LIVE_STATE: WorkspaceSessionLiveState = { kind: "unknown" };
const UNLINKED_RUNNER_LIVE_STATE: WorkspaceSessionLiveState = {
  kind: "unavailable",
  reason:
    "The runner of this session has no repository folder for this workspace. Set it up under Runners.",
  offline: true,
  sessions: new Map(),
  faults: new Map(),
};

/** The state of a session depends only on its own runner. */
export const runnerSessionLiveState = (
  states: WorkspaceLiveStates | undefined,
  runnerId: string,
): WorkspaceSessionLiveState =>
  states
    ? (states.get(runnerId) ?? UNLINKED_RUNNER_LIVE_STATE)
    : UNKNOWN_WORKSPACE_SESSION_LIVE_STATE;

/** True when two maps hold the same keys with values that `same` accepts. */
export const sameEntries = <Value>(
  left: ReadonlyMap<string, Value>,
  right: ReadonlyMap<string, Value>,
  same: (left: Value, right: Value) => boolean,
): boolean => {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    const other = right.get(key);
    if (other === undefined || !same(value, other)) return false;
  }
  return true;
};

const sameLiveFacts = (
  left: WorkspaceSessionLiveFacts,
  right: WorkspaceSessionLiveFacts,
): boolean =>
  left.activityState === right.activityState &&
  left.waitingOnBackground === right.waitingOnBackground &&
  left.pendingQuestion === right.pendingQuestion &&
  left.pendingPermission === right.pendingPermission &&
  left.fault === right.fault &&
  left.statusUnavailableReason === right.statusUnavailableReason &&
  left.pendingInputs.size === right.pendingInputs.size &&
  [...left.pendingInputs].every((input) => right.pendingInputs.has(input));

const sameFault = (left: WorkspaceSessionFault, right: WorkspaceSessionFault): boolean =>
  left.message === right.message && left.statusUnavailable === right.statusUnavailable;

/** True when two live states of a workspace report the same facts. */
export const sameWorkspaceSessionLiveState = (
  left: WorkspaceSessionLiveState,
  right: WorkspaceSessionLiveState,
): boolean => {
  if (left.kind === "unknown" || right.kind === "unknown") return left.kind === right.kind;
  if (left.kind !== right.kind) return false;
  if (
    left.kind === "unavailable" &&
    right.kind === "unavailable" &&
    (left.reason !== right.reason || left.offline !== right.offline)
  )
    return false;
  return (
    sameEntries(left.sessions, right.sessions, sameLiveFacts) &&
    sameEntries(left.faults, right.faults, sameFault)
  );
};

type MutableLiveFacts = {
  status: WorkspaceActivitySession["status"];
  waitingOnBackground: boolean;
  statusUnavailableReason: string | null;
  pendingQuestion: boolean;
  pendingPermission: boolean;
  pendingInputs: Set<string>;
  fault: string | null;
};

/** Reduce the live sessions of one workspace to one fact record per root, keyed by identity. */
export const foldWorkspaceSessionLiveFacts = (
  sessions: ReadonlyMap<string, WorkspaceActivitySession>,
  faults: ReadonlyMap<string, WorkspaceSessionFault>,
): ReadonlyMap<string, WorkspaceSessionLiveFacts> => {
  const owners = new Map<string, MutableLiveFacts>();
  for (const [key, session] of sessions) {
    const ownerKey = resolveWorkspaceSessionOwnerKey(sessions, key);
    const ownerSession = sessions.get(ownerKey) ?? session;
    const owner = owners.get(ownerKey) ?? {
      status: ownerSession.status,
      waitingOnBackground: isAgentSessionWaitingOnBackgroundState(ownerSession),
      statusUnavailableReason: null,
      pendingQuestion: false,
      pendingPermission: false,
      pendingInputs: new Set<string>(),
      fault: null,
    };
    const fault = faults.get(key);
    owner.statusUnavailableReason ??=
      session.statusUnavailableReason ?? (fault?.statusUnavailable ? fault.message : null);
    owner.pendingQuestion ||= session.pendingQuestions.length > 0;
    owner.pendingPermission ||= session.pendingApprovals.length > 0;
    for (const request of session.pendingQuestions) {
      owner.pendingInputs.add(JSON.stringify([key, "question", pendingInputIdentity(request)]));
    }
    for (const request of session.pendingApprovals) {
      owner.pendingInputs.add(JSON.stringify([key, "permission", pendingInputIdentity(request)]));
    }
    owner.fault ??= fault?.message ?? null;
    owners.set(ownerKey, owner);
  }

  const facts = new Map<string, WorkspaceSessionLiveFacts>();
  for (const [key, owner] of owners) {
    // Members of a parent cycle own each other, so none of them is a root.
    if (resolveWorkspaceSessionOwnerKey(sessions, key) !== key) continue;
    const activityState = getAgentSessionActivityState({
      status: owner.status,
      hasPendingInput: owner.pendingQuestion || owner.pendingPermission,
    });
    facts.set(key, {
      activityState,
      waitingOnBackground: owner.waitingOnBackground && activityState === "running",
      pendingQuestion: owner.pendingQuestion,
      pendingPermission: owner.pendingPermission,
      pendingInputs: owner.pendingInputs,
      fault: owner.fault,
      statusUnavailableReason: owner.statusUnavailableReason,
    });
  }
  return facts;
};

/**
 * Reduce the live sessions of one workspace to the three badge booleans.
 *
 * Subagent pending input is attributed to its nearest reported ancestor, the
 * same attribution the Agent Studio read model performs.
 */
export const foldWorkspaceActivityBadges = (
  sessions: ReadonlyMap<string, WorkspaceActivitySession>,
  archivedSessionKeys: ReadonlySet<string>,
): WorkspaceActivityBadges & { statusUnavailableReason: string | null } => {
  const counted = new Map<string, WorkspaceActivitySession>();
  let statusUnavailableReason: string | null = null;
  for (const [key, session] of sessions) {
    if (!isArchivedBranch(sessions, archivedSessionKeys, key)) {
      counted.set(key, session);
      statusUnavailableReason ??= session.statusUnavailableReason;
    }
  }

  let inputRequired = false;
  let error = false;
  let active = false;
  for (const facts of foldWorkspaceSessionLiveFacts(counted, new Map()).values()) {
    const { activityState } = facts;
    if (activityState === "waiting_input") {
      inputRequired = true;
      continue;
    }
    if (isAgentSessionActivityWorking(activityState)) {
      active ||= facts.statusUnavailableReason === null;
      continue;
    }
    if (activityState === "error") {
      error = true;
    }
  }

  return { inputRequired, error, active, statusUnavailableReason };
};
