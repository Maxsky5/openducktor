import {
  taskHasSessionPage,
  taskNeedsInput,
  roleWorkflowForTask,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import {
  DEFAULT_APPEARANCE_SETTINGS,
  type AgentSessionRecord,
  type RuntimeKind,
  type RuntimeProfileId,
  type SideChat,
  type SidebarSessionGrouping,
  type WorkspaceRecord,
  type WorkspaceSession,
} from "@openducktor/contracts";
import {
  type SessionNavigationTarget,
  sessionNavigationTargetKey,
} from "./session-navigation-target";
import type {
  WorkspaceSessionLiveFacts,
  WorkspaceSessionLiveState,
} from "../../workspace-activity/workspace-activity-state";
import {
  isAgentSessionActivityActive,
  isAgentSessionActivityWorking,
} from "../../lib/agent-session-activity-state";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
  handoffLinkIdentities,
} from "../../lib/agent-session-identity";
import { sideChatIdentity } from "../side-chat-model";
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
  "workspaceId" | "workspaceName" | "checkout" | "abbreviation" | "tileColor" | "iconDataUrl"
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
  workspaceDrafts?: readonly WorkspaceSessionDraft[];
  /** Startup state keyed by draft ID, derived from `StartupAttemptStore`. */
  workspaceDraftStartups?: ReadonlyMap<string, WorkspaceDraftStartupNavigationState>;
  /** Active or recently handed-off startup state keyed by saved workspace session ID. */
  workspaceStartupSessions?: ReadonlyMap<string, WorkspaceSessionStartupNavigationState>;
  live: WorkspaceSessionLiveState;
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
  /** Cached records for the preview. Opening it does not fetch tasks or session history. */
  context:
    | { kind: "task"; task: TaskCard; sessions: readonly AgentSessionRecord[] }
    | { kind: "workspace"; session: WorkspaceSession; isStarting?: true }
    | {
        kind: "workspace_draft";
        draftId: string;
        lifecycle: WorkspaceSessionDraftLifecycle;
        isStarting: boolean;
        startupAttemptId: string | null;
      };
};

export type SessionNavigationGroupId = "needs_you" | "running" | "recent";

export type SessionNavigationGroup = {
  id: SessionNavigationGroupId;
  entries: SessionNavigationEntry[];
};

export type SessionNavigationSourceIssue = {
  workspace: SessionNavigationWorkspace;
  source: "tasks" | "task_sessions" | "workspace_sessions" | "side_chats" | "live_status";
  message: string;
};

type TaskBlockTarget = Extract<SessionNavigationTarget, { kind: "task" | "task_session" }>;
type TaskBlockSnapshot = {
  workspaceId: string;
  tasks: { taskId: string; blocked: boolean; target: TaskBlockTarget | null }[];
};

export type SessionNavigationModel = {
  /** Always Needs you, Running, and Recent, in this order. */
  groups: SessionNavigationGroup[];
  entryCount: number;
  /** True while a source has not answered yet. Entries shown so far stay usable. */
  isLoading: boolean;
  /** The workspaces with a source that has not answered yet. */
  loadingWorkspaceIds: string[];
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
];

/**
 * Join saved records, task state, live facts, and activity times into the three sidebar groups.
 *
 * Only saved task roots and saved, non-archived workspace roots become entries, so live
 * sessions without a saved record never appear. Each entry belongs to exactly one group.
 */
export const buildSessionNavigationModel = (
  workspaces: readonly SessionNavigationWorkspaceSources[],
  grouping: SidebarSessionGrouping = DEFAULT_APPEARANCE_SETTINGS.sidebarSessionGrouping,
): SessionNavigationModel => {
  const entries = workspaces.flatMap((sources) => {
    const children = sideChatAttention(sources);
    return [
      ...taskEntries(sources, grouping, children),
      ...workspaceEntries(sources, children),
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
      entries: (grouped.get(id) ?? []).sort(compareEntries),
    })),
    entryCount: entries.length,
    isLoading: workspaces.some(isWorkspaceLoading),
    loadingWorkspaceIds: workspaces
      .filter(isWorkspaceLoading)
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
  const record = latestStartedRecord(read.data);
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
  facts: WorkspaceSessionLiveFacts | null;
  /** A fault of the session or of its live subagents. */
  fault: string | null;
  /** The failure message when the current status of the session could not be read. */
  statusFailure: string | null;
};

/** A session fault stays on its entry also when the session has no live facts. */
export const sessionLiveFactsOf = (
  live: WorkspaceSessionLiveState,
  identity: AgentSessionIdentity | null,
): SessionLiveFacts => {
  if (!identity || live.kind === "unknown") {
    return { facts: null, fault: null, statusFailure: null };
  }
  const key = agentSessionIdentityKey(identity);
  const facts = live.sessions.get(key) ?? null;
  const ownFault = live.faults.get(key);
  const statusFailure =
    facts?.statusUnavailableReason ?? (ownFault?.statusUnavailable ? ownFault.message : null);
  return {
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
const sessionStatus = (
  live: WorkspaceSessionLiveState,
  { facts, statusFailure }: SessionLiveFacts,
): SessionNavigationStatus => {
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

/** Select the latest started saved session, with a stable identity tie-breaker. */
const latestStartedRecord = (records: readonly AgentSessionRecord[]): AgentSessionRecord | null => {
  let latest: AgentSessionRecord | null = null;
  for (const record of records) {
    if (!latest || isNewerRecord(record, latest)) {
      latest = record;
    }
  }
  return latest;
};

const isNewerRecord = (record: AgentSessionRecord, current: AgentSessionRecord): boolean =>
  Date.parse(record.startedAt) > Date.parse(current.startedAt) ||
  (Date.parse(record.startedAt) === Date.parse(current.startedAt) &&
    agentSessionIdentityKey(record) < agentSessionIdentityKey(current));

/** A child can request attention without changing the parent's running state or pending input. */
function sideChatAttention(sources: SessionNavigationWorkspaceSources) {
  const parents = new Map<
    string,
    { attention: Set<SessionNavigationAttentionReason>; fault: string | null }
  >();
  for (const chat of sources.sideChats?.status === "ready" ? sources.sideChats.data : []) {
    if (!chat.used || chat.readOnly) continue;
    const identity = sideChatIdentity(chat);
    const owner =
      chat.parent.kind === "workspace_session"
        ? "chat:" + chat.parent.sessionId
        : "task:" + agentSessionIdentityKey({ ...chat.parent.first, runnerId: identity.runnerId });
    const child = sessionLiveFactsOf(sources.live, identity);
    const signals = parents.get(owner) ?? {
      attention: new Set<SessionNavigationAttentionReason>(),
      fault: null,
    };
    for (const reason of liveAttention(child.facts)) signals.attention.add(reason);
    if (child.facts?.activityState === "error" || child.fault)
      signals.fault ??= child.fault ?? "A side chat failed.";
    if (signals.attention.size || signals.fault) parents.set(owner, signals);
  }
  return (parent: string, live: SessionLiveFacts) => {
    const child = parents.get(parent);
    const own = liveAttention(live.facts);
    const attention = child ? [...new Set([...own, ...child.attention])] : own;
    return { attention, fault: live.fault ?? child?.fault ?? null };
  };
}

const taskEntries = (
  sources: SessionNavigationWorkspaceSources,
  grouping: SidebarSessionGrouping,
  children: ReturnType<typeof sideChatAttention>,
): SessionNavigationEntry[] => {
  if (sources.tasks.status !== "ready") return [];
  const { workspace, live } = sources;
  const entries: SessionNavigationEntry[] = [];
  for (const task of sources.tasks.data) {
    if (!taskHasSessionPage(task)) continue;
    const read = sources.taskSessions.get(task.id);
    if (read?.status !== "ready") continue;
    const previousMembers = new Set<string>();
    const firstMembers = new Map<string, string>();
    for (const record of read.data) {
      for (const link of record.handoff?.links ?? []) {
        const { from, to } = handoffLinkIdentities(link);
        previousMembers.add(agentSessionIdentityKey(from));
        firstMembers.set(agentSessionIdentityKey(to), agentSessionIdentityKey(record));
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
              context: { kind: "task", task, sessions: read.data },
            },
          ),
        );
      }
      continue;
    }
    const hasActiveSession =
      live.kind === "ready" &&
      activeRecords.some((record) => {
        const { facts, statusFailure } = sessionLiveFactsOf(live, toAgentSessionIdentity(record));
        return (
          facts !== null &&
          statusFailure === null &&
          isAgentSessionActivityActive(facts.activityState)
        );
      });
    const blockedRecord =
      isBlocked && !hasActiveSession ? latestStartedRecord(activeRecords) : null;
    let latest: SessionNavigationEntry | null = null;
    let needsInput = false;
    for (const record of activeRecords) {
      const identity = toAgentSessionIdentity(record);
      const liveFacts = sessionLiveFactsOf(live, identity);
      const { facts } = liveFacts;
      const key = agentSessionIdentityKey(identity);
      const { attention, fault } = children("task:" + (firstMembers.get(key) ?? key), liveFacts);
      if (record === blockedRecord) attention.push("blocked");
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
          attention,
          status: sessionStatus(live, liveFacts),
          startedAt: parseTimestamp(record.startedAt),
          time: taskSessionTime(record),
          fault,
          context: { kind: "task", task, sessions: read.data },
        },
      );
      if (grouping === "none") {
        entries.push(entry);
        continue;
      }
      if (attention.length > 0) {
        needsInput = true;
        entries.push(entry);
        continue;
      }
      const running = entry.status.kind === "running";
      const latestRunning = latest?.status.kind === "running";
      if (
        !latest ||
        (running && !latestRunning) ||
        (running === latestRunning && compareEntries(entry, latest) < 0)
      ) {
        latest = entry;
      }
    }
    // A task awaiting input has no idle row for its past sessions.
    if (latest && (!needsInput || latest.status.kind === "running")) {
      entries.push(latest);
    }
  }
  return entries;
};

const workspaceEntries = (
  sources: SessionNavigationWorkspaceSources,
  children: ReturnType<typeof sideChatAttention>,
): SessionNavigationEntry[] => {
  if (sources.workspaceSessions.status !== "ready") return [];
  const { workspace, live, workspaceStartupSessions } = sources;
  return sources.workspaceSessions.data.flatMap((record): SessionNavigationEntry[] => {
    if (record.archivedAt !== null) return [];
    const liveFacts = sessionLiveFactsOf(live, workspaceSessionIdentity(record));
    const { attention, fault } = children("chat:" + record.id, liveFacts);
    const startup = workspaceStartupSessions?.get(record.id);
    const baseStatus = sessionStatus(live, liveFacts);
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
    const entry = navigationEntry(
      { kind: "workspace_session", workspaceId: workspace.workspaceId, sessionId: record.id },
      {
        workspace,
        title,
        runtimeKind: record.runtimeKind,
        runtimeProfileId: record.runtimeProfileId,
        workflowTone: null,
        attention,
        status,
        startedAt: record.createdAt,
        time:
          record.lastActivityAt === undefined
            ? { kind: "started", at: record.createdAt }
            : { kind: "activity", at: record.lastActivityAt },
        fault,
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
        context: {
          kind: "workspace_draft",
          draftId: draft.id,
          lifecycle: draft.lifecycle,
          isStarting,
          startupAttemptId: startup?.startupAttemptId ?? null,
        },
      },
    );
  });
};

const entryGroup = (entry: SessionNavigationEntry): SessionNavigationGroupId => {
  if (entry.attention.length > 0) return "needs_you";
  if (entry.status.kind === "running") return "running";
  return "recent";
};

const entryOrderTime = (entry: SessionNavigationEntry): number | null => {
  if (entryGroup(entry) === "running") return entry.startedAt;
  return entry.time.kind === "none" ? null : entry.time.at;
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
  if (left.key === right.key) return 0;
  return left.key < right.key ? -1 : 1;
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
  ...(sources.live.kind === "unavailable"
    ? [
        {
          workspace: sources.workspace,
          source: "live_status" as const,
          message: sources.live.reason,
        },
      ]
    : []),
];

const isWorkspaceLoading = (sources: SessionNavigationWorkspaceSources): boolean =>
  sources.tasks.status === "loading" ||
  sources.workspaceSessions.status === "loading" ||
  sources.sideChats?.status === "loading" ||
  [...sources.taskSessions.values()].some((read) => read.status === "loading");
