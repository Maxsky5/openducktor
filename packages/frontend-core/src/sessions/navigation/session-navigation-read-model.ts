import {
  taskHasSessionPage,
  taskNeedsInput,
  roleWorkflowForTask,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import {
  blockedTaskSession,
  canResendSubagentResult,
  currentTaskSession,
  hasActiveSubagentDelivery,
} from "@openducktor/core";
import {
  DEFAULT_APPEARANCE_SETTINGS,
  type AgentChatRef,
  type AgentSessionRecord,
  type RuntimeKind,
  type RuntimeProfileId,
  type SessionSnooze,
  type SideChat,
  type SubagentLink,
  type LiveSubagentRun,
  type SubagentRun,
  type SidebarSessionGrouping,
  type WorkspaceRecord,
  type WorkspaceSession,
} from "@openducktor/contracts";
import {
  type SessionNavigationTarget,
  sessionNavigationTargetKey,
} from "./session-navigation-target";
import {
  runnerSessionLiveState,
  type WorkspaceLiveStates,
  type WorkspaceSessionLiveFacts,
  type WorkspaceSessionLiveState,
} from "../../workspace-activity/workspace-activity-state";
import { workspaceCheckoutMissingMessage } from "../../workspaces/workspace-runner";
import {
  isAgentSessionActivityActive,
  isAgentSessionActivityWorking,
} from "../../lib/agent-session-activity-state";
import {
  agentChatKey,
  agentSessionIdentityKey,
  toAgentSessionIdentity,
  handoffLinkIdentities,
  handoffNativeSessionOf,
} from "../../lib/agent-session-identity";
import { subagentChat, isSubagentChat } from "../../queries/subagents";
import { childTree, sideChatIdentity, hasActiveDelegation } from "../side-chat-model";
import { buildRoleWorkflowState } from "../../lib/agent-workflow-state";
import { parseTimestamp } from "../../lib/timestamps";
import {
  workspaceSessionIdentity,
  workspaceSessionTitle,
} from "../agent-orchestrator/session-read-model/workspace-session-records";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import type { WorkflowStepTone } from "../../types/agent-workflow";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import {
  type WorkspaceSessionDraft,
  type WorkspaceSessionDraftLifecycle,
  workspaceSessionDraftTitle,
} from "../../drafts/new-workspace-session-draft-store";

/**
 * One server read as the sidebar sees it. Loading and failure never become empty data.
 * A failed refresh keeps the last data and reports the failure beside it.
 */
export type SessionNavigationRead<Data> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: Data; refreshError: string | null };

export type SessionNavigationWorkspace = Pick<
  WorkspaceRecord,
  "workspaceId" | "workspaceName" | "checkouts" | "abbreviation" | "tileColor" | "iconDataUrl"
>;

export type WorkspaceSessionStartupNavigationState = {
  title: string | null;
  isStarting: boolean;
  originDraftKey?: string;
};

export type WorkspaceDraftStartupNavigationState = {
  startupAttemptId: string;
  isStarting: boolean;
  failed: boolean;
  submittedComposer: AgentChatComposerDraft | null;
};

export type SessionNavigationWorkspaceSources = {
  workspace: SessionNavigationWorkspace;
  tasks: SessionNavigationRead<TaskCard[]>;
  /** Saved task sessions by task ID, for the tasks in `tasks`. */
  taskSessions: ReadonlyMap<string, SessionNavigationRead<AgentSessionRecord[]>>;
  workspaceSessions: SessionNavigationRead<WorkspaceSession[]>;
  sideChats?: SessionNavigationRead<SideChat[]>;
  /** The snoozes of the workspace. A host without session snoozes has none. */
  snoozes?: SessionNavigationRead<SessionSnooze[]>;
  subagents?: SessionNavigationRead<SubagentLink[]>;
  runs?: readonly (LiveSubagentRun & { runnerId: string })[];
  workspaceDrafts?: readonly WorkspaceSessionDraft[];
  /** Startup state keyed by draft ID, derived from `StartupAttemptStore`. */
  workspaceDraftStartups?: ReadonlyMap<string, WorkspaceDraftStartupNavigationState>;
  /** Active or recently handed-off startup state keyed by saved workspace session ID. */
  workspaceStartupSessions?: ReadonlyMap<string, WorkspaceSessionStartupNavigationState>;
  /** Undefined until the activity observer watches the workspace. */
  live: WorkspaceLiveStates | undefined;
};

export type SessionNavigationAttentionReason = "question" | "permission" | "blocked";

type SessionNavigationStatus =
  /** `waitingOnBackground`: the agent has no reply and waits on background tasks. */
  | { kind: "running"; waitingOnBackground?: true }
  | { kind: "settled"; failed: boolean }
  /** Live status has not answered yet. */
  | { kind: "checking" }
  /** Live status is lost. Known attention still applies. */
  | { kind: "unavailable"; reason: string };

/**
 * Time shown for an entry and used to order entries outside the Running group.
 *
 * `started` means no later activity time is known, so the UI must not present it as the
 * latest activity.
 */
type SessionNavigationTime =
  | { kind: "activity"; at: number }
  | { kind: "started"; at: number }
  | { kind: "none" };

/**
 * One sidebar entry. Its target opens it, and the key of that target identifies it.
 *
 * A `task` target is a blocked task that has no saved session.
 */
export type SessionNavigationEntry = {
  key: string;
  /** Stable React list key across draft -> saved handoff so the sidebar row morphs in place. */
  listKey?: string;
  target: SessionNavigationTarget;
  attentionChildId?: string;
  workspace: SessionNavigationWorkspace;
  title: string;
  /** Saved runtime identity, or null for a task without a saved session. */
  runtimeKind: RuntimeKind | null;
  /** Saved runtime profile identity when known. */
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  /** Workflow state for a task session. Other entries have no workflow role. */
  workflowTone: WorkflowStepTone | null;
  attention: SessionNavigationAttentionReason[];
  status: SessionNavigationStatus;
  /** Saved session start time keeps running rows independent of activity updates. */
  startedAt: number | null;
  time: SessionNavigationTime;
  fault: string | null;
  /** The conversation of a saved task session or chat. Snooze commands name it. */
  chat: AgentChatRef | null;
  /** The snooze of the conversation. A snoozed entry shows in Snoozed unless it needs you. */
  snooze: SessionNavigationSnooze | null;
  /** Cached records for the preview. Opening it does not fetch tasks or session history. */
  context:
    | { kind: "task"; task: TaskCard; sessions: readonly AgentSessionRecord[] }
    | { kind: "workspace"; session: WorkspaceSession; isStarting?: true }
    | {
        kind: "workspace_draft";
        draftId: string;
        runnerId?: string | null | undefined;
        lifecycle: WorkspaceSessionDraftLifecycle;
        isStarting: boolean;
        startupAttemptId: string | null;
      };
};

export function sessionEntryRunnerId({ target, context }: SessionNavigationEntry) {
  if (target.kind === "task_session") return target.identity.runnerId;
  if (context.kind === "workspace") return context.session.runnerId;
  if (context.kind === "workspace_draft") return context.runnerId;
  if (context.kind === "task") return context.task.runnerId ?? context.task.pendingRunnerId;
  return null;
}

export type SessionNavigationSnooze = Pick<SessionSnooze, "snoozedAt" | "wakeAt">;

export type SessionNavigationGroupId = "needs_you" | "running" | "recent" | "snoozed";

export type SessionNavigationGroup = {
  id: SessionNavigationGroupId;
  entries: SessionNavigationEntry[];
};

export type SessionNavigationSourceIssue = {
  workspace: SessionNavigationWorkspace;
  source:
    | "tasks"
    | "task_sessions"
    | "workspace_sessions"
    | "side_chats"
    | "snoozes"
    | "subagents"
    | "live_status";
  message: string;
};

type TaskBlockTarget = Extract<SessionNavigationTarget, { kind: "task" | "task_session" }>;
type TaskBlockSnapshot = {
  workspaceId: string;
  tasks: { taskId: string; blocked: boolean; target: TaskBlockTarget | null }[];
};

export type SessionNavigationModel = {
  /** Always Needs you, Running, Recent, and Snoozed, in this order. */
  groups: SessionNavigationGroup[];
  entryCount: number;
  /** True while a source has not answered yet. Entries shown so far stay usable. */
  isLoading: boolean;
  /** The workspaces with a source that has not answered yet. */
  loadingWorkspaceIds: string[];
  /**
   * The workspaces whose live session status has not arrived yet. Their sessions show `checking`,
   * and the status can move them to another group when it arrives.
   */
  liveLoadingWorkspaceIds: string[];
  issues: SessionNavigationSourceIssue[];
  /** Confirmed task state before grouping can hide its row. */
  taskBlocks: TaskBlockSnapshot[];
};

/** The saved session of an entry, or null for a task without a session or a draft. */
export const readSessionEntryIdentity = (
  entry: Pick<SessionNavigationEntry, "target" | "context">,
): AgentSessionIdentity | null => {
  if (entry.target.kind === "task_session") return entry.target.identity;
  return entry.context.kind === "workspace"
    ? workspaceSessionIdentity(entry.context.session)
    : null;
};

export const SESSION_NAVIGATION_GROUP_ORDER: readonly SessionNavigationGroupId[] = [
  "needs_you",
  "running",
  "recent",
  "snoozed",
];

/** The groups that start folded: Snoozed holds the sessions that the user set aside. */
export const SESSION_NAVIGATION_GROUPS_FOLDED_AT_START: ReadonlySet<SessionNavigationGroupId> =
  new Set(["snoozed"]);

/** Reports whether a group is folded: its start fold, changed when the user toggled the group. */
export const isSessionGroupFolded = (id: SessionNavigationGroupId, toggled: boolean): boolean =>
  toggled !== SESSION_NAVIGATION_GROUPS_FOLDED_AT_START.has(id);

/**
 * Join saved records, task state, live facts, activity times, and snoozes into the sidebar groups.
 *
 * Only saved task roots and saved, non-archived workspace roots become entries, so live
 * sessions without a saved record never appear. Each entry belongs to exactly one group.
 */
export const buildSessionNavigationModel = (
  workspaces: readonly SessionNavigationWorkspaceSources[],
  grouping: SidebarSessionGrouping = DEFAULT_APPEARANCE_SETTINGS.sidebarSessionGrouping,
): SessionNavigationModel => {
  const entries = workspaces.flatMap((sources) => {
    const children = childActivity(sources);
    const snoozes = snoozesByChat(sources);
    return [
      ...taskEntries(sources, grouping, children, snoozes),
      ...workspaceEntries(sources, children, snoozes),
      ...workspaceDraftEntries(sources),
    ];
  });
  const grouped = new Map<SessionNavigationGroupId, SessionNavigationEntry[]>(
    SESSION_NAVIGATION_GROUP_ORDER.map((id) => [id, []]),
  );
  for (const entry of entries) {
    grouped.get(entryGroup(entry))?.push(entry);
  }
  return {
    groups: SESSION_NAVIGATION_GROUP_ORDER.map((id) => ({
      id,
      entries: (grouped.get(id) ?? []).sort(id === "snoozed" ? compareSnoozed : compareEntries),
    })),
    entryCount: entries.length,
    isLoading: workspaces.some(isWorkspaceLoading),
    loadingWorkspaceIds: workspaces
      .filter(isWorkspaceLoading)
      .map((sources) => sources.workspace.workspaceId),
    liveLoadingWorkspaceIds: workspaces
      .filter(
        ({ live }) => !live || Array.from(live.values()).some(({ kind }) => kind === "unknown"),
      )
      .map((sources) => sources.workspace.workspaceId),
    issues: workspaces.flatMap(workspaceIssues),
    taskBlocks: workspaces.flatMap(taskBlockSnapshot),
  };
};

/**
 * The model of one workspace, from the model of every workspace. The entries keep their objects
 * and their order, so a switch between both lists builds no entry again. With no workspace, the
 * model is empty.
 */
export const scopeSessionNavigationModel = (
  model: SessionNavigationModel,
  workspaceId: string | null,
): SessionNavigationModel => {
  const groups = model.groups.map((group) => ({
    id: group.id,
    entries: group.entries.filter((entry) => entry.workspace.workspaceId === workspaceId),
  }));
  return {
    groups,
    entryCount: groups.reduce((count, group) => count + group.entries.length, 0),
    isLoading: workspaceId !== null && model.loadingWorkspaceIds.includes(workspaceId),
    loadingWorkspaceIds: model.loadingWorkspaceIds.filter((id) => id === workspaceId),
    liveLoadingWorkspaceIds: model.liveLoadingWorkspaceIds.filter((id) => id === workspaceId),
    issues: model.issues.filter((issue) => issue.workspace.workspaceId === workspaceId),
    taskBlocks: model.taskBlocks.filter((block) => block.workspaceId === workspaceId),
  };
};

const taskBlockSnapshot = (sources: SessionNavigationWorkspaceSources): TaskBlockSnapshot[] => {
  if (sources.tasks.status !== "ready" || sources.tasks.refreshError !== null) return [];
  return [
    {
      workspaceId: sources.workspace.workspaceId,
      tasks: sources.tasks.data
        .filter((task) => taskHasSessionPage(task))
        .map((task) => ({
          taskId: task.id,
          blocked: taskNeedsInput(task),
          target: taskBlockTarget(sources, task),
        })),
    },
  ];
};

const taskBlockTarget = (
  sources: SessionNavigationWorkspaceSources,
  task: TaskCard,
): TaskBlockTarget | null => {
  const read = sources.taskSessions.get(task.id);
  if (!taskNeedsInput(task) || read?.status !== "ready" || read.refreshError !== null) {
    return null;
  }
  const record = currentTaskSession(read.data);
  return record
    ? {
        kind: "task_session",
        workspaceId: sources.workspace.workspaceId,
        taskId: task.id,
        role: record.role,
        identity: toAgentSessionIdentity(record),
      }
    : { kind: "task", workspaceId: sources.workspace.workspaceId, taskId: task.id, role: null };
};

const navigationEntry = (
  target: SessionNavigationTarget,
  entry: Omit<SessionNavigationEntry, "key" | "target">,
): SessionNavigationEntry => ({ key: sessionNavigationTargetKey(target), target, ...entry });

type SessionLiveFacts = {
  /** The state of the runner that owns the session. */
  live: WorkspaceSessionLiveState;
  facts: WorkspaceSessionLiveFacts | null;
  /** A fault of the session or of its live subagents. */
  fault: string | null;
  /** The failure message when the current status of the session could not be read. */
  statusFailure: string | null;
};

/** A session fault stays on its entry also when the session has no live facts. */
export const sessionLiveFactsOf = (
  states: WorkspaceLiveStates | undefined,
  runnerId: string,
  identity: AgentSessionIdentity | null,
): SessionLiveFacts => {
  const live = runnerSessionLiveState(states, runnerId);
  if (!identity || live.kind === "unknown") {
    return { live, facts: null, fault: null, statusFailure: null };
  }
  const key = agentSessionIdentityKey(identity);
  const facts = live.sessions.get(key) ?? null;
  const ownFault = live.faults.get(key);
  const statusFailure =
    facts?.statusUnavailableReason ?? (ownFault?.statusUnavailable ? ownFault.message : null);
  return {
    live,
    facts,
    fault: facts?.fault ?? ownFault?.message ?? null,
    statusFailure,
  };
};

const liveAttention = (
  facts: WorkspaceSessionLiveFacts | null,
): SessionNavigationAttentionReason[] => {
  const reasons: SessionNavigationAttentionReason[] = [];
  if (facts?.pendingQuestion) reasons.push("question");
  if (facts?.pendingPermission) reasons.push("permission");
  return reasons;
};

/**
 * A lost stream cannot confirm running or idle state, so only a ready stream reports it.
 * A ready stream without the session means that the session is not running. A failed status
 * read of the session makes its status unknown, also when an older snapshot stays.
 */
const sessionStatus = ({
  live,
  facts,
  statusFailure,
}: SessionLiveFacts): SessionNavigationStatus => {
  if (live.kind === "unknown") return { kind: "checking" };
  if (live.kind === "unavailable") return { kind: "unavailable", reason: live.reason };
  if (statusFailure !== null) return { kind: "unavailable", reason: statusFailure };
  if (facts && isAgentSessionActivityWorking(facts.activityState))
    return facts.waitingOnBackground
      ? { kind: "running", waitingOnBackground: true }
      : { kind: "running" };
  return { kind: "settled", failed: facts?.activityState === "error" };
};

const taskSessionTime = (record: AgentSessionRecord): SessionNavigationTime => {
  if (record.lastActivityAt !== undefined) return { kind: "activity", at: record.lastActivityAt };
  const startedAt = parseTimestamp(record.startedAt);
  return startedAt === null ? { kind: "none" } : { kind: "started", at: startedAt };
};

function subagentProblemLabel(run: SubagentRun) {
  if (run.deliveryProblem) return run.deliveryProblem.reason;
  if (run.delivery === "unknown") return "Delivery unknown";
  if (run.delivery === "failed") return "Delivery failed";
  if (run.status === "failed" && !hasActiveSubagentDelivery(run)) return null;
  if (run.problem) return run.problem.reason;
  if (run.status === "delivery_unknown") return "Delivery unknown";
  if (run.status === "unconfirmed") return "Activity unconfirmed";
  if (run.status === "failed") return "Failed";
  return null;
}

/** Aggregate each request at its root. Only the owning child opens the reply form. */
function childActivity(sources: SessionNavigationWorkspaceSources) {
  const linked =
    sources.subagents?.status === "ready" ? sources.subagents.data.map(subagentChat) : [];
  const owners = [
    ...(sources.sideChats?.status === "ready" ? sources.sideChats.data : []),
    ...linked,
  ];
  const tree = childTree(owners);
  const parents = new Map<
    string,
    {
      attention: Set<SessionNavigationAttentionReason>;
      fault: string | null;
      working: boolean;
      childId?: string;
    }
  >();
  const signalsFor = (parent: AgentChatRef, runnerId: string) => {
    const root = tree.root(parent);
    const owner =
      root.kind === "workspace_session"
        ? "chat:" + root.sessionId
        : "task:" + agentSessionIdentityKey({ ...root.first, runnerId });
    let signals = parents.get(owner);
    if (!signals) {
      signals = { attention: new Set(), fault: null, working: false };
      parents.set(owner, signals);
    }
    return signals;
  };
  for (const chat of owners) {
    if (!chat.used || chat.readOnly) continue;
    const identity = sideChatIdentity(chat);
    const child = sessionLiveFactsOf(sources.live, identity.runnerId, identity);
    const attention = liveAttention(child.facts);
    const signals = signalsFor(chat.parent, identity.runnerId);
    for (const reason of attention) signals.attention.add(reason);
    if (attention.length && isSubagentChat(chat)) signals.childId ??= chat.id;
    // A managed run owns its outcome. Its session can stay in error after the parent got the result.
    if (child.fault) signals.fault ??= child.fault;
    else if (!isSubagentChat(chat) && child.facts?.activityState === "error")
      signals.fault ??= "A side chat failed.";
  }
  const runs = sources.runs ?? [];
  const latest = new Map(runs.map(({ run }) => [run.subagentId, run]));
  for (const { parent, run, runnerId } of runs) {
    // An earlier result can still be in flight or require a resend after a follow-up.
    const active = hasActiveDelegation(run);
    if (
      latest.get(run.subagentId) !== run &&
      !active &&
      !run.deliveryProblem &&
      !canResendSubagentResult(run)
    )
      continue;
    const signals = signalsFor(parent, runnerId);
    if (active) signals.working = true;
    const issue = subagentProblemLabel(run);
    if (issue) signals.fault ??= run.title + " · " + issue;
    for (const input of run.pendingInput) {
      signals.attention.add(input.kind === "question" ? "question" : "permission");
      if (run.session) signals.childId ??= run.subagentId;
    }
  }
  return (key: string, live: SessionLiveFacts) => {
    const signals = parents.get(key);
    const own = liveAttention(live.facts);
    const attention = signals ? [...new Set([...own, ...signals.attention])] : own;
    const status = sessionStatus(live);
    return {
      attention,
      fault: live.fault ?? signals?.fault ?? null,
      ...(!own.length && signals?.childId && { attentionChildId: signals.childId }),
      status:
        signals?.working && status.kind === "settled"
          ? ({ kind: "running", waitingOnBackground: true } as const)
          : status,
    };
  };
}

type SnoozeOf = (chat: AgentChatRef) => SessionNavigationSnooze | null;

const snoozesByChat = (sources: SessionNavigationWorkspaceSources): SnoozeOf => {
  const snoozes = new Map<string, SessionNavigationSnooze>();
  for (const { chat, snoozedAt, wakeAt } of sources.snoozes?.status === "ready"
    ? sources.snoozes.data
    : [])
    snoozes.set(agentChatKey(chat), { snoozedAt, wakeAt });
  if (snoozes.size === 0) return () => null;
  return (chat) => snoozes.get(agentChatKey(chat)) ?? null;
};

/**
 * Pick the row of a task as if no session were snoozed. When the pick is snoozed, the task row
 * shows the best session that started after it and is not snoozed, or the task has no row outside
 * Snoozed. Each snoozed entry has its own row in Snoozed.
 */
const taskRows = (candidates: readonly SessionNavigationEntry[]): SessionNavigationEntry[] => {
  const pick = bestTaskRow(candidates);
  if (!pick?.snooze) return pick ? [pick] : [];
  const newer = bestTaskRow(
    candidates.filter(
      (entry) =>
        !entry.snooze &&
        (entry.startedAt ?? -Infinity) > (pick.startedAt ?? Number.POSITIVE_INFINITY),
    ),
  );
  return newer ? [newer] : [];
};

/** A running session first, then the newest in its group. */
const bestTaskRow = (entries: readonly SessionNavigationEntry[]): SessionNavigationEntry | null => {
  let best: SessionNavigationEntry | null = null;
  for (const entry of entries) {
    const running = entry.status.kind === "running";
    const bestRunning = best?.status.kind === "running";
    if (
      !best ||
      (running && !bestRunning) ||
      (running === bestRunning && compareEntries(entry, best) < 0)
    )
      best = entry;
  }
  return best;
};

const taskEntries = (
  sources: SessionNavigationWorkspaceSources,
  grouping: SidebarSessionGrouping,
  children: ReturnType<typeof childActivity>,
  snoozeOf: SnoozeOf,
): SessionNavigationEntry[] => {
  if (sources.tasks.status !== "ready") return [];
  const { workspace, live } = sources;
  const entries: SessionNavigationEntry[] = [];
  for (const task of sources.tasks.data) {
    if (!taskHasSessionPage(task)) continue;
    const read = sources.taskSessions.get(task.id);
    if (read?.status !== "ready") continue;
    const previousMembers = new Set<string>();
    const firstMembers = new Map<string, AgentSessionRecord>();
    for (const record of read.data) {
      for (const link of record.handoff?.links ?? []) {
        const { from, to } = handoffLinkIdentities(link);
        previousMembers.add(agentSessionIdentityKey(from));
        firstMembers.set(agentSessionIdentityKey(to), record);
      }
    }
    const activeRecords = read.data.filter(
      (record) => !previousMembers.has(agentSessionIdentityKey(record)),
    );
    const isBlocked = taskNeedsInput(task);
    if (read.data.length === 0) {
      // Only a current empty read proves that the task has no saved session.
      if (isBlocked && read.refreshError === null) {
        entries.push(
          navigationEntry(
            { kind: "task", workspaceId: workspace.workspaceId, taskId: task.id, role: null },
            {
              workspace,
              title: task.title,
              runtimeKind: null,
              workflowTone: null,
              attention: ["blocked"],
              status: { kind: "settled", failed: false },
              startedAt: null,
              time: { kind: "none" },
              fault: null,
              chat: null,
              snooze: null,
              context: { kind: "task", task, sessions: read.data },
            },
          ),
        );
      }
      continue;
    }
    const blockedRecord = isBlocked
      ? blockedTaskSession(read.data, (record) => {
          const own = sessionLiveFactsOf(live, record.runnerId, toAgentSessionIdentity(record));
          const { facts, statusFailure } = own;
          return (
            own.live.kind === "ready" &&
            facts !== null &&
            statusFailure === null &&
            isAgentSessionActivityActive(facts.activityState)
          );
        })
      : null;
    const candidates: SessionNavigationEntry[] = [];
    let needsInput = false;
    for (const record of activeRecords) {
      const identity = toAgentSessionIdentity(record);
      const liveFacts = sessionLiveFactsOf(live, identity.runnerId, identity);
      const { facts } = liveFacts;
      const key = agentSessionIdentityKey(identity);
      const first = firstMembers.get(key) ?? record;
      const activity = children("task:" + agentSessionIdentityKey(first), liveFacts);
      const { attention } = activity;
      if (record === blockedRecord) attention.push("blocked");
      const chat: AgentChatRef = {
        kind: "task_session",
        workspaceId: workspace.workspaceId,
        taskId: task.id,
        role: record.role,
        first: handoffNativeSessionOf(first),
      };
      const entry = navigationEntry(
        {
          kind: "task_session",
          workspaceId: workspace.workspaceId,
          taskId: task.id,
          role: record.role,
          identity,
        },
        {
          workspace,
          title: task.title,
          runtimeKind: record.runtimeKind,
          runtimeProfileId: record.runtimeProfileId,
          workflowTone: buildRoleWorkflowState({
            task,
            role: record.role,
            workflow: roleWorkflowForTask(task, record.role),
            liveSession: facts?.activityState ?? "none",
            hasSession: true,
            waitingOnBackground: facts?.waitingOnBackground ?? false,
          }).tone,
          ...activity,
          startedAt: parseTimestamp(record.startedAt),
          time: taskSessionTime(record),
          chat,
          snooze: snoozeOf(chat),
          context: { kind: "task", task, sessions: read.data },
        },
      );
      // A runtime handoff gives the chain a new session, and its row stays the same row.
      if (first !== record) {
        entry.listKey = `task_session:${workspace.workspaceId}:${agentSessionIdentityKey(first)}`;
      }
      if (grouping === "none") {
        entries.push(entry);
        continue;
      }
      if (attention.length > 0) {
        needsInput = true;
        entries.push(entry);
        continue;
      }
      if (entry.snooze) entries.push(entry);
      candidates.push(entry);
    }
    // A task awaiting input has no idle row for its past sessions.
    for (const row of taskRows(candidates)) {
      if (needsInput && row.status.kind !== "running") continue;
      // The row of a task keeps the key of the task when the task starts a new session, or when a
      // blocked task without a session starts its first one, so the row moves to its new group.
      row.listKey = sessionNavigationTargetKey({
        kind: "task",
        workspaceId: workspace.workspaceId,
        taskId: task.id,
        role: null,
      });
      entries.push(row);
    }
  }
  return entries;
};

const workspaceEntries = (
  sources: SessionNavigationWorkspaceSources,
  children: ReturnType<typeof childActivity>,
  snoozeOf: SnoozeOf,
): SessionNavigationEntry[] => {
  if (sources.workspaceSessions.status !== "ready") return [];
  const { workspace, live, workspaceStartupSessions } = sources;
  return sources.workspaceSessions.data.flatMap((record): SessionNavigationEntry[] => {
    if (record.archivedAt !== null) return [];
    const liveFacts = sessionLiveFactsOf(live, record.runnerId, workspaceSessionIdentity(record));
    const activity = children("chat:" + record.id, liveFacts);
    const startup = workspaceStartupSessions?.get(record.id);
    const baseStatus = activity.status;
    const status: SessionNavigationStatus =
      startup?.isStarting && baseStatus.kind === "settled" && !baseStatus.failed
        ? { kind: "running" }
        : baseStatus;
    const hasRecordTitle =
      Boolean(record.manualTitle?.trim()) || Boolean(record.generatedTitle?.trim());
    const title =
      !hasRecordTitle && startup?.title?.trim()
        ? startup.title.trim()
        : workspaceSessionTitle(record);
    const chat: AgentChatRef = {
      kind: "workspace_session",
      workspaceId: workspace.workspaceId,
      sessionId: record.id,
    };
    const entry = navigationEntry(
      { kind: "workspace_session", workspaceId: workspace.workspaceId, sessionId: record.id },
      {
        workspace,
        title,
        runtimeKind: record.runtimeKind,
        runtimeProfileId: record.runtimeProfileId,
        workflowTone: null,
        ...activity,
        status,
        startedAt: record.createdAt,
        time:
          record.lastActivityAt === undefined
            ? { kind: "started", at: record.createdAt }
            : { kind: "activity", at: record.lastActivityAt },
        chat,
        snooze: snoozeOf(chat),
        context: startup?.isStarting
          ? { kind: "workspace", session: record, isStarting: true }
          : { kind: "workspace", session: record },
      },
    );
    if (startup?.originDraftKey) {
      entry.listKey = startup.originDraftKey;
    }
    return [entry];
  });
};

const workspaceDraftEntries = (
  sources: SessionNavigationWorkspaceSources,
): SessionNavigationEntry[] => {
  const drafts = sources.workspaceDrafts;
  if (!drafts || drafts.length === 0) return [];
  const { workspace, workspaceDraftStartups } = sources;
  return drafts.map((draft) => {
    const startup = workspaceDraftStartups?.get(draft.id);
    const isStarting = startup?.isStarting ?? false;
    return navigationEntry(
      {
        kind: "workspace_session_draft",
        workspaceId: workspace.workspaceId,
        draftId: draft.id,
      },
      {
        workspace,
        title: workspaceSessionDraftTitle(draft, startup?.submittedComposer),
        runtimeKind: draft.options.selectedModel?.runtimeKind ?? null,
        runtimeProfileId: draft.options.selectedModel?.runtimeProfileId ?? null,
        workflowTone: null,
        attention: [],
        status: isStarting
          ? { kind: "running" }
          : {
              kind: "settled",
              failed: startup?.failed ?? false,
            },
        startedAt: draft.createdAt,
        time: { kind: "activity", at: draft.updatedAt },
        fault: null,
        chat: null,
        snooze: null,
        context: {
          kind: "workspace_draft",
          draftId: draft.id,
          ...(draft.options.runnerId && { runnerId: draft.options.runnerId }),
          lifecycle: draft.lifecycle,
          isStarting,
          startupAttemptId: startup?.startupAttemptId ?? null,
        },
      },
    );
  });
};

/** The group of a row as if it were not snoozed. */
const liveGroup = (entry: SessionNavigationEntry): Exclude<SessionNavigationGroupId, "snoozed"> => {
  if (entry.attention.length > 0) return "needs_you";
  if (entry.status.kind === "running") return "running";
  return "recent";
};

/** Attention first, so a snoozed row that needs you shows in Needs you before the host wakes it. */
const entryGroup = (entry: SessionNavigationEntry): SessionNavigationGroupId => {
  const group = liveGroup(entry);
  return entry.snooze && group !== "needs_you" ? "snoozed" : group;
};

/** Task rows pick by this time as if no session were snoozed. */
const entryOrderTime = (entry: SessionNavigationEntry): number | null => {
  if (liveGroup(entry) === "running") return entry.startedAt;
  return entry.time.kind === "none" ? null : entry.time.at;
};

const compareKeys = (left: SessionNavigationEntry, right: SessionNavigationEntry): number => {
  if (left.key === right.key) return 0;
  return left.key < right.key ? -1 : 1;
};

/**
 * Drafts sit at the top of Recent ordered newest-updated first, ahead of saved recent sessions.
 * Running uses start time; other groups use activity. Newest first, then the stable key.
 */
const compareEntries = (left: SessionNavigationEntry, right: SessionNavigationEntry): number => {
  const leftIsDraft = left.context.kind === "workspace_draft";
  const rightIsDraft = right.context.kind === "workspace_draft";
  if (leftIsDraft !== rightIsDraft) {
    return leftIsDraft ? -1 : 1;
  }
  const leftTime = entryOrderTime(left);
  const rightTime = entryOrderTime(right);
  if (leftTime !== rightTime) {
    if (leftTime === null) return 1;
    if (rightTime === null) return -1;
    return rightTime - leftTime;
  }
  return compareKeys(left, right);
};

/** Soonest wake first. Rows without a wake time come last, the most recently snoozed first. */
const compareSnoozed = (left: SessionNavigationEntry, right: SessionNavigationEntry): number => {
  const leftWake = left.snooze?.wakeAt ?? null;
  const rightWake = right.snooze?.wakeAt ?? null;
  if (leftWake !== rightWake) {
    if (leftWake === null) return 1;
    if (rightWake === null) return -1;
    return leftWake - rightWake;
  }
  const snoozedOrder = (right.snooze?.snoozedAt ?? 0) - (left.snooze?.snoozedAt ?? 0);
  if (snoozedOrder !== 0) return snoozedOrder;
  return compareKeys(left, right);
};

const readFailure = (read: SessionNavigationRead<unknown>): string | null => {
  if (read.status === "error") return read.message;
  return read.status === "ready" ? read.refreshError : null;
};

const readIssue = (
  workspace: SessionNavigationWorkspace,
  source: SessionNavigationSourceIssue["source"],
  read: SessionNavigationRead<unknown>,
): SessionNavigationSourceIssue[] => {
  const message = readFailure(read);
  return message === null ? [] : [{ workspace, source, message }];
};

const taskSessionIssue = (
  sources: SessionNavigationWorkspaceSources,
): SessionNavigationSourceIssue[] => {
  const failures = [...sources.taskSessions.values()].flatMap((read) => {
    const message = readFailure(read);
    return message === null ? [] : [message];
  });
  const [firstFailure] = failures;
  if (firstFailure === undefined) return [];
  const message =
    failures.length === 1
      ? firstFailure
      : `${firstFailure} (${failures.length} tasks could not load their sessions.)`;
  return [{ workspace: sources.workspace, source: "task_sessions", message }];
};

const workspaceIssues = (
  sources: SessionNavigationWorkspaceSources,
): SessionNavigationSourceIssue[] => [
  ...readIssue(sources.workspace, "tasks", sources.tasks),
  ...taskSessionIssue(sources),
  ...readIssue(sources.workspace, "workspace_sessions", sources.workspaceSessions),
  ...(sources.sideChats ? readIssue(sources.workspace, "side_chats", sources.sideChats) : []),
  ...(sources.snoozes ? readIssue(sources.workspace, "snoozes", sources.snoozes) : []),
  ...(sources.subagents ? readIssue(sources.workspace, "subagents", sources.subagents) : []),
  ...liveIssue(sources),
];

/** An offline runner shows on its own sessions. It is a list problem only when no runner is online. */
const liveIssue = ({
  workspace,
  live,
}: SessionNavigationWorkspaceSources): SessionNavigationSourceIssue[] => {
  const states = Array.from(live?.values() ?? []);
  const lost = states.filter((state) => state.kind === "unavailable");
  const failure =
    lost.find((state) => !state.offline) ?? (lost.length === states.length ? lost[0] : undefined);
  const message =
    failure?.reason ??
    (live && !workspace.checkouts.length
      ? workspaceCheckoutMissingMessage(workspace.workspaceName)
      : null);
  return message === null ? [] : [{ workspace, source: "live_status", message }];
};

const isWorkspaceLoading = (sources: SessionNavigationWorkspaceSources): boolean =>
  sources.tasks.status === "loading" ||
  sources.workspaceSessions.status === "loading" ||
  sources.sideChats?.status === "loading" ||
  sources.snoozes?.status === "loading" ||
  sources.subagents?.status === "loading" ||
  [...sources.taskSessions.values()].some((read) => read.status === "loading");
