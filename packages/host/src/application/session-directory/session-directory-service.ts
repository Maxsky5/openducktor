import {
  type AgentSessionLiveSnapshot,
  type AgentSessionModelSelection,
  type AgentSessionRecord,
  formatSessionId,
  formatSessionLink,
  parseSessionId,
  type SessionAddress,
  type SessionDirectoryEntry,
  type SessionDirectoryListInput,
  type SessionDirectoryListResult,
  type SessionDirectoryStatus,
  type SideChat,
  type TaskAgentSessions,
  type WorkspaceRef,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { SideChatStorePort } from "../../ports/side-chat-store-port";
import type { RuntimeQueryError } from "../../ports/runtime-query-error";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { TaskServiceError } from "../tasks/task-service";
import type { WorkspaceSettingsError } from "../workspaces/workspace-settings-service";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import type { TaskReference } from "../../ports/task-repository-ports";
import {
  hasBlockingInput,
  hasForegroundTurn,
} from "../agent-sessions/session-foreground-readiness";
import { sessionSendTargetKey } from "./session-send-tracker";
import {
  foldText,
  rankSessionDirectorySources,
  type SearchableDirectorySource,
} from "./session-directory-relevance";

/** The failures of the reads that the Session Directory and the session tools join. */
export type SessionDirectoryError =
  | HostError
  | RuntimeQueryError
  | TaskStoreError
  | TaskServiceError
  | WorkspaceSettingsError;

/** An open workspace, with the name that its entries show. */
type DirectoryScope = WorkspaceRef & { readonly workspaceName: string };

/** The reads that the Session Directory joins. Each one exists for another host read. */
export type SessionDirectoryDependencies = {
  readonly workspaceScope: (
    workspaceId: string,
  ) => Effect.Effect<DirectoryScope, SessionDirectoryError>;
  /** Every open workspace, for a search of all workspaces. */
  readonly workspaceScopes: () => Effect.Effect<DirectoryScope[], SessionDirectoryError>;
  readonly listTaskReferences: (
    scope: WorkspaceRef,
  ) => Effect.Effect<TaskReference[], SessionDirectoryError>;
  readonly listTaskSessions: (
    scope: WorkspaceRef & { taskIds: string[] },
  ) => Effect.Effect<TaskAgentSessions[], SessionDirectoryError>;
  readonly listSideChats: SideChatStorePort["list"];
  readonly listActiveChats: (
    scope: WorkspaceRef,
  ) => Effect.Effect<WorkspaceSession[], SessionDirectoryError>;
  readonly listArchivedChats: (
    scope: WorkspaceRef,
  ) => Effect.Effect<WorkspaceSession[], SessionDirectoryError>;
  /** The label of each catalog role, by role ID. */
  readonly roleLabels: () => Effect.Effect<ReadonlyMap<string, string>, SessionDirectoryError>;
  /** The live sessions of a workspace on its runners. */
  readonly liveSnapshots: (
    workspaceId: string,
  ) => Effect.Effect<ReadonlyArray<AgentSessionLiveSnapshot>, SessionDirectoryError>;
};

/** A search of the sessions of a workspace: text, task, archived chats, order, and page. */
type SessionDirectorySearch = Omit<SessionDirectoryListInput, "sessionIds">;

/** The entries of session IDs. An earlier member of a handoff chain names its active session. */
type SessionDirectoryLookup = {
  readonly scope: WorkspaceRef;
  /** The entry of a requested session ID, or undefined when the session is not available. */
  readonly entryOf: (sessionId: string) => SessionDirectoryEntry | undefined;
};

export type SessionDirectory = {
  readonly search: (
    input: SessionDirectorySearch,
  ) => Effect.Effect<SessionDirectoryListResult, SessionDirectoryError>;
  readonly lookup: (
    workspaceId: string,
    sessionIds: readonly string[],
    includeSideChats?: boolean,
  ) => Effect.Effect<SessionDirectoryLookup, SessionDirectoryError>;
};

/** One directory entry with its handoff members and internal searchable fields. */
type DirectorySource = SearchableDirectorySource;

export const liveStatus = (
  snapshot: AgentSessionLiveSnapshot | undefined,
): SessionDirectoryStatus => {
  if (!snapshot) return "not_attached";
  if (hasBlockingInput(snapshot)) return "waiting_for_input";
  if (snapshot.launchFailure) return "error";
  return hasForegroundTurn(snapshot) ? "running" : "idle";
};

const recordActivity = (record: AgentSessionRecord): number =>
  record.lastActivityAt ?? Date.parse(record.startedAt);

/** The records that end a handoff chain, each with the earlier members that it replaced. */
const activeTaskRecords = (records: readonly AgentSessionRecord[]) => {
  const earlier = new Set<string>();
  const membersOfActive = new Map<string, string[]>();
  for (const record of records) {
    const links = record.handoff?.links ?? [];
    const last = links.at(-1);
    if (!last) continue;
    for (const { runnerId, from } of links)
      earlier.add(sessionSendTargetKey({ ...from, runnerId }));
    const activeKey = sessionSendTargetKey({ ...last.to, runnerId: last.runnerId });
    membersOfActive.set(activeKey, [
      ...(membersOfActive.get(activeKey) ?? []),
      ...links.map(({ from }) => from.externalSessionId),
    ]);
  }
  return records.flatMap((record) => {
    const key = sessionSendTargetKey(record);
    return earlier.has(key) ? [] : [{ record, earlierSessionIds: membersOfActive.get(key) ?? [] }];
  });
};

const resolveWorkspaceFamilyRoot = (
  workspaceSessionId: string,
  sideChats: readonly SideChat[],
): string => {
  for (const child of sideChats) {
    if (child.kind === "workspace_session" && child.record.id === workspaceSessionId) {
      return child.parent.sessionId;
    }
  }
  return workspaceSessionId;
};

const readCursor = (cursor: string | undefined): Effect.Effect<number, HostValidationError> => {
  if (cursor === undefined) return Effect.succeed(0);
  const offset = Number(cursor);
  return Number.isSafeInteger(offset) && offset >= 0
    ? Effect.succeed(offset)
    : Effect.fail(
        new HostValidationError({
          field: "cursor",
          message: "The cursor is not valid. Pass nextCursor of the previous page, or omit it.",
        }),
      );
};

type EntryFields = Omit<
  SessionDirectoryEntry,
  "sessionId" | "link" | "address" | "kind" | "taskId" | "role" | "externalSessionId"
>;

/** One entry: its ID, link, kind, task, and role come from its address, so they cannot drift. */
const directoryEntry = (
  address: SessionAddress,
  externalSessionId: string,
  fields: EntryFields,
): SessionDirectoryEntry => ({
  sessionId: formatSessionId(address),
  link: formatSessionLink(address),
  address,
  kind: address.kind,
  ...(address.kind === "task" && { taskId: address.taskId, role: address.role }),
  externalSessionId,
  ...fields,
});

/** The model field of an entry, from the model that the session record names. */
const directoryModel = (
  selection: AgentSessionModelSelection | null,
): Pick<SessionDirectoryEntry, "model"> =>
  selection
    ? {
        model: {
          providerId: selection.providerId,
          modelId: selection.modelId,
          ...(selection.variant && { variant: selection.variant }),
        },
      }
    : {};

/** Builds the entries of one workspace: one for each chat and each handoff chain of a task. */
const buildSessionDirectorySources = (input: {
  workspaceId: string;
  workspaceName: string;
  tasks: readonly TaskReference[];
  taskSessions: readonly TaskAgentSessions[];
  sideChats: readonly SideChat[];
  chats: readonly WorkspaceSession[];
  roleLabels: ReadonlyMap<string, string>;
  snapshots: ReadonlyArray<AgentSessionLiveSnapshot>;
}): DirectorySource[] => {
  const snapshots = new Map(
    input.snapshots.map((snapshot) => [sessionSendTargetKey(snapshot.ref), snapshot]),
  );
  const titles = new Map(input.tasks.map((task) => [task.id, task.title]));
  const sources: DirectorySource[] = [];
  const addTask = (
    taskId: string,
    agentSessions: readonly AgentSessionRecord[],
    child?: { title: string; sideChat: NonNullable<SessionDirectoryEntry["sideChat"]> },
  ) => {
    const title = titles.get(taskId);
    if (title === undefined) return;
    for (const { record, earlierSessionIds } of activeTaskRecords(agentSessions)) {
      const address: SessionAddress = {
        workspaceId: input.workspaceId,
        kind: "task",
        taskId,
        role: record.role,
        externalSessionId: record.externalSessionId,
      };
      const roleLabel = input.roleLabels.get(record.role) ?? record.role;
      const displayName = child?.title ?? `${title} · ${roleLabel}`;
      const roleFields = roleLabel === record.role ? [record.role] : [roleLabel, record.role];
      sources.push({
        entry: directoryEntry(address, record.externalSessionId, {
          workspaceName: input.workspaceName,
          runnerId: record.runnerId,
          ...(child && { sideChat: child.sideChat }),
          displayName,
          runtimeKind: record.runtimeKind,
          ...(record.runtimeProfileId && { runtimeProfileId: record.runtimeProfileId }),
          ...directoryModel(record.selectedModel),
          workingDirectory: record.workingDirectory,
          status: liveStatus(snapshots.get(sessionSendTargetKey(record))),
          lastActivityAt: new Date(recordActivity(record)).toISOString(),
          archived: false,
        }),
        memberIds: earlierSessionIds.map((externalSessionId) =>
          formatSessionId({ kind: "task", taskId, externalSessionId }),
        ),
        primaryFields: child ? [displayName, taskId] : [title, displayName, taskId],
        secondaryFields: child ? [...roleFields, child.sideChat.parentTitle] : roleFields,
      });
    }
  };
  const addChat = (chat: WorkspaceSession, sideChat?: SessionDirectoryEntry["sideChat"]) => {
    // A draft chat has no runtime session yet, so it has nothing to read or message.
    if (chat.externalSessionId === null) return;
    const address: SessionAddress = {
      workspaceId: input.workspaceId,
      kind: "workspace",
      workspaceSessionId: chat.id,
    };
    const displayName = displayTitle(chat);
    sources.push({
      entry: directoryEntry(address, chat.externalSessionId, {
        workspaceName: input.workspaceName,
        ...(sideChat && { sideChat }),
        displayName,
        runnerId: chat.runnerId,
        runtimeKind: chat.runtimeKind,
        ...(chat.runtimeProfileId && { runtimeProfileId: chat.runtimeProfileId }),
        ...directoryModel(chat.selectedModel),
        workingDirectory: chat.executionTarget.workingDirectory,
        status: liveStatus(
          snapshots.get(
            sessionSendTargetKey({ ...chat, externalSessionId: chat.externalSessionId }),
          ),
        ),
        lastActivityAt: new Date(chat.lastActivityAt ?? chat.updatedAt).toISOString(),
        archived: chat.archivedAt !== null,
      }),
      memberIds: [],
      primaryFields: [displayName],
      secondaryFields: sideChat ? [sideChat.parentTitle] : [],
    });
  };
  for (const { taskId, agentSessions } of input.taskSessions) addTask(taskId, agentSessions);
  for (const chat of input.chats) addChat(chat);
  if (input.sideChats.length === 0) return sources;
  const rootById = entriesById(sources);
  for (const child of input.sideChats) {
    const ref = child.parent;
    const root = rootById(
      formatSessionId(
        ref.kind === "workspace_session"
          ? { kind: "workspace", workspaceSessionId: ref.sessionId }
          : { kind: "task", taskId: ref.taskId, externalSessionId: ref.first.externalSessionId },
      ),
    );
    if (!root) continue;
    const sideChat = { id: child.id, parent: root.address, parentTitle: root.displayName };
    if (child.kind === "workspace_session") addChat(child.record, sideChat);
    else if (root.address.kind === "task")
      addTask(root.address.taskId, child.records, { title: child.title, sideChat });
  }
  return sources;
};

/**
 * Filters, orders, and pages the entries of a search. Relevance searches rank by match class,
 * context scope tier, field tier, text match quality, recency, and session identity; recent
 * searches keep case- and diacritic-insensitive substring filtering in newest-activity order.
 */
const searchPage = (
  sources: readonly DirectorySource[],
  input: Omit<SessionDirectorySearch, "cursor">,
  offset: number,
  workspaceFamilyRootId?: string,
): SessionDirectoryListResult => {
  const eligible = sources.filter(({ entry }) => {
    if (entry.archived && input.includeArchived !== true) return false;
    if (input.taskId !== undefined && entry.taskId !== input.taskId) return false;
    return true;
  });
  let ordered: SessionDirectoryEntry[];
  if (input.order === "relevance") {
    ordered = rankSessionDirectorySources(eligible, input.query ?? "", {
      workspaceId: input.workspaceId,
      context: input.context,
      workspaceFamilyRootId,
    });
  } else {
    const otherWorkspace = (entry: SessionDirectoryEntry): number =>
      entry.address.workspaceId === input.workspaceId ? 0 : 1;
    const query = foldText(input.query?.trim() ?? "");
    const matched =
      query.length === 0
        ? eligible.map(({ entry }) => entry)
        : eligible.flatMap(({ entry }) =>
            foldText(entry.displayName).includes(query) ||
            (entry.taskId !== undefined && foldText(entry.taskId).includes(query))
              ? [entry]
              : [],
          );
    ordered = matched.toSorted(
      (left, right) =>
        otherWorkspace(left) - otherWorkspace(right) ||
        right.lastActivityAt.localeCompare(left.lastActivityAt) ||
        left.sessionId.localeCompare(right.sessionId),
    );
  }
  const end = offset + input.limit;
  return {
    entries: ordered.slice(offset, end),
    nextCursor: end < ordered.length ? String(end) : null,
    total: ordered.length,
  };
};

/** The entry of each session ID. An earlier member of a handoff chain names its active session. */
const entriesById = (sources: readonly DirectorySource[]) => {
  const byId = new Map<string, SessionDirectoryEntry>();
  for (const { entry, memberIds } of sources) {
    byId.set(entry.sessionId, entry);
    for (const memberId of memberIds) byId.set(memberId, entry);
  }
  return (sessionId: string): SessionDirectoryEntry | undefined => {
    const parsed = parseSessionId(sessionId);
    return parsed ? byId.get(formatSessionId(parsed)) : undefined;
  };
};

/** What a read needs: the tasks whose sessions it reads (all, some, or none), and which chats. */
type DirectoryReads = {
  readonly taskIds: "all" | ReadonlySet<string> | null;
  readonly chats: boolean;
  readonly archivedChats: boolean;
  readonly children: "none" | "used" | "all";
};

/** A search reads archived chats only on request, and no chat for a task filter. */
const searchReads = (input: SessionDirectorySearch): DirectoryReads => ({
  taskIds: input.taskId === undefined ? "all" : new Set([input.taskId]),
  chats: input.taskId === undefined,
  children: input.includeSideChats ? "used" : "none",
  archivedChats: input.includeArchived === true,
});

/** A lookup reads only the tasks and the chats that its IDs name, archived chats included. */
const lookupReads = (sessionIds: readonly string[], includeSideChats: boolean): DirectoryReads => {
  const parsed = sessionIds.flatMap((id) => {
    const session = parseSessionId(id);
    return session ? [session] : [];
  });
  const taskIds = new Set(
    parsed.flatMap((session) => (session.kind === "task" ? [session.taskId] : [])),
  );
  const chats = parsed.some((session) => session.kind === "workspace");
  return {
    taskIds: taskIds.size === 0 ? null : taskIds,
    chats,
    archivedChats: chats,
    children: includeSideChats ? "all" : "none",
  };
};

/**
 * The managed sessions of a workspace: task sessions of every task, closed tasks included, and
 * chats, archived chats included. Subagent sessions are not saved, so they never show.
 */
export const createSessionDirectory = (deps: SessionDirectoryDependencies): SessionDirectory => {
  const sourcesFor = (
    scope: DirectoryScope,
    reads: DirectoryReads,
    workspaceContextSessionId?: string,
  ) =>
    Effect.gen(function* () {
      const tasks = reads.taskIds === null ? [] : yield* deps.listTaskReferences(scope);
      const taskIds = tasks.flatMap(({ id }) =>
        reads.taskIds === "all" || reads.taskIds?.has(id) ? [id] : [],
      );
      const none = Effect.succeed<WorkspaceSession[]>([]);
      const [taskSessions, activeChats, archivedChats, roleLabels, snapshots, sideChats] =
        yield* Effect.all(
          [
            taskIds.length === 0
              ? Effect.succeed<TaskAgentSessions[]>([])
              : deps.listTaskSessions({ ...scope, taskIds }),
            reads.chats ? deps.listActiveChats(scope) : none,
            reads.chats && reads.archivedChats ? deps.listArchivedChats(scope) : none,
            // Only the entries of task sessions show a role label.
            taskIds.length === 0
              ? Effect.succeed<ReadonlyMap<string, string>>(new Map())
              : deps.roleLabels(),
            deps.liveSnapshots(scope.workspaceId),
            reads.children === "none" || (!reads.chats && !taskIds.length)
              ? Effect.succeed<SideChat[]>([])
              : deps.listSideChats(
                  scope,
                  reads.taskIds === "all" ? undefined : { taskIds, chats: reads.chats },
                ),
          ],
          { concurrency: "unbounded" },
        );
      return {
        workspaceId: scope.workspaceId,
        workspaceFamilyRootId:
          workspaceContextSessionId === undefined
            ? undefined
            : resolveWorkspaceFamilyRoot(workspaceContextSessionId, sideChats),
        sources: buildSessionDirectorySources({
          workspaceId: scope.workspaceId,
          workspaceName: scope.workspaceName,
          tasks,
          taskSessions,
          sideChats:
            reads.children === "used" ? sideChats.filter((child) => child.used) : sideChats,
          chats: [...activeChats, ...archivedChats],
          roleLabels,
          snapshots,
        }),
      };
    });
  return {
    search: (input) =>
      Effect.gen(function* () {
        const offset = yield* readCursor(input.cursor);
        const scopes = input.allWorkspaces
          ? yield* deps.workspaceScopes()
          : [yield* deps.workspaceScope(input.workspaceId)];
        const workspaceContextSessionId =
          input.order === "relevance" && input.context?.kind === "workspace"
            ? input.context.workspaceSessionId
            : undefined;
        const loaded = yield* Effect.forEach(
          scopes,
          (scope) =>
            sourcesFor(
              scope,
              searchReads(input),
              scope.workspaceId === input.workspaceId ? workspaceContextSessionId : undefined,
            ),
          { concurrency: "unbounded" },
        );
        const workspaceFamilyRootId = loaded.find(
          (item) => item.workspaceId === input.workspaceId,
        )?.workspaceFamilyRootId;
        return searchPage(
          loaded.flatMap((item) => item.sources),
          input,
          offset,
          workspaceFamilyRootId,
        );
      }),
    lookup: (workspaceId, sessionIds, includeSideChats = false) =>
      Effect.gen(function* () {
        const scope = yield* deps.workspaceScope(workspaceId);
        const { sources } = yield* sourcesFor(scope, lookupReads(sessionIds, includeSideChats));
        const entryOf = entriesById(sources);
        return { scope, entryOf };
      }),
  };
};
