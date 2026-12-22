import {
  type AgentSessionModelSelection,
  type AgentSessionRecord,
  formatSessionId,
  parseSessionId,
  REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY,
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  type SessionDirectoryEntry,
  type SessionDirectoryListInput,
  type SessionDirectorySearchContext,
  type SideChat,
  type SessionKey,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { connectionHost, connectionOf } from "../connection/client-connection";
import { useHostCapability } from "../connection/use-host-capability";
import { errorMessage } from "../lib/errors";
import { loadSessionDirectoryEntry, sideChatDirectoryInput } from "./session-directory-entry-batch";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";
import { workspaceListQueryOptions } from "./workspace";

const SESSION_SEARCH_LIMIT = 5;
/** Older hosts do not exclude the current session, so ask for one extra entry to keep 5 rows. */
const LEGACY_SESSION_SEARCH_LIMIT = 6;
const SESSION_SEARCH_STALE_TIME_MS = 30_000;

export type SessionDirectorySearchQueryKey = readonly [
  "session-directory",
  string,
  "search",
  string,
  string,
];

/** Canonical, collision-free cache key segment for an autocomplete search context. */
export const sessionDirectoryContextKey = (
  context?: SessionDirectorySearchContext | null,
): string => {
  if (!context) return "none";
  return context.kind === "task"
    ? JSON.stringify([context.kind, context.taskId, context.externalSessionId ?? null])
    : JSON.stringify([context.kind, context.workspaceSessionId]);
};

export const sessionDirectoryQueryKeys = {
  all: ["session-directory"] as const,
  workspace: (workspaceId: string) => ["session-directory", workspaceId] as const,
  search: (
    workspaceId: string,
    query: string,
    context?: SessionDirectorySearchContext | null,
  ): SessionDirectorySearchQueryKey => [
    "session-directory",
    workspaceId,
    "search",
    sessionDirectoryContextKey(context),
    query,
  ],
  entry: (workspaceId: string, sessionId: string) =>
    ["session-directory", workspaceId, "entry", sessionId] as const,
};

/** True when `queryKey` is a search query for the same workspace and autocomplete context. */
export const matchesSessionDirectorySearchScope = (
  queryKey: readonly unknown[],
  workspaceId: string,
  contextKey: string,
): boolean =>
  queryKey[0] === sessionDirectoryQueryKeys.all[0] &&
  queryKey[1] === workspaceId &&
  queryKey[2] === "search" &&
  queryKey[3] === contextKey;

/** True when the connected host supports `context` ranking on `session_directory_list`. */
export const supportsSessionDirectoryContext = (queryClient: QueryClient): boolean =>
  connectionOf(queryClient).host.hasCapability?.(REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY) !==
  false;

/**
 * Sessions matching the query, ordered by match class, context scope, field priority, text match
 * quality, and recency. A bare `@` query (`""`) with context reads only the current workspace (and
 * current task when inside a task) so same-context sessions load immediately.
 */
export const sessionDirectorySearchQueryOptions = (
  queryClient: QueryClient,
  workspaceId: string,
  query: string,
  context?: SessionDirectorySearchContext | null,
) =>
  queryOptions<SessionDirectoryEntry[]>({
    queryKey: sessionDirectoryQueryKeys.search(workspaceId, query, context),
    queryFn: async () => {
      const supportsContext = supportsSessionDirectoryContext(queryClient);
      const currentContextOnly = query.length === 0 && supportsContext && Boolean(context);
      const input: SessionDirectoryListInput = {
        workspaceId,
        query,
        ...sideChatDirectoryInput(queryClient),
        allWorkspaces: !currentContextOnly,
        order: "relevance",
        limit: supportsContext ? SESSION_SEARCH_LIMIT : LEGACY_SESSION_SEARCH_LIMIT,
      };
      if (supportsContext && context) {
        input.context = context;
        if (currentContextOnly && context.kind === "task") {
          input.taskId = context.taskId;
        }
      }
      return (await connectionHost(queryClient).sessionDirectoryList(input)).entries;
    },
    staleTime: SESSION_SEARCH_STALE_TIME_MS,
  });

/**
 * The directory entry of one session, or null when the session no longer exists. An address of an
 * earlier member of a runtime handoff chain gives the entry of the active session. Task and
 * Workspace Session events invalidate it. The entry stays in the cache without a reader, so a
 * session that opens again shows its chips in its first frame.
 */
export const sessionEntryQueryOptions = (queryClient: QueryClient, address: SessionKey) => {
  const sessionId = formatSessionId(address);
  return queryOptions<SessionDirectoryEntry | null>({
    queryKey: sessionDirectoryQueryKeys.entry(address.workspaceId, sessionId),
    queryFn: () => loadSessionDirectoryEntry(queryClient, address.workspaceId, sessionId),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
};

/** Reads the directory entry of one session, from the cache when it holds the entry. */
export const resolveSessionEntry = (
  queryClient: QueryClient,
  address: SessionKey,
): Promise<SessionDirectoryEntry | null> =>
  queryClient.fetchQuery(sessionEntryQueryOptions(queryClient, address));

/**
 * Marks stale the entries of the sessions of these tasks and the picker searches of the workspace,
 * after a task event. Shown chips read their entries again.
 */
export const invalidateTaskSessionDirectoryEntries = (
  queryClient: QueryClient,
  workspaceId: string,
  taskIds: readonly string[],
): Promise<void> => {
  const changed = new Set(taskIds);
  return queryClient.invalidateQueries({
    queryKey: sessionDirectoryQueryKeys.all,
    predicate: (query) => {
      if (query.queryKey[2] === "search") return true;
      if (query.queryKey[1] !== workspaceId) return false;
      const session = parseSessionId(String(query.queryKey[3]));
      return session?.kind === "task" && changed.has(session.taskId);
    },
  });
};

const directoryModelKey = (model: AgentSessionModelSelection | null) =>
  model ? [model.providerId, model.modelId, model.variant ?? null] : null;

const taskSessionRecordsKey = (records: readonly AgentSessionRecord[]): string =>
  JSON.stringify(
    records
      .map((record) =>
        JSON.stringify([
          record.externalSessionId,
          record.role,
          record.runtimeKind,
          record.runtimeProfileId ?? null,
          directoryModelKey(record.selectedModel),
          record.handoff ?? null,
        ]),
      )
      .sort(),
  );

/**
 * Marks stale task directory entries and searches when a task's session records change
 * structurally (or on first observation), skipping activity-only updates.
 */
export const invalidateTaskSessionDirectoryForRecords = (
  queryClient: QueryClient,
  workspaceId: string,
  taskId: string,
  previous: readonly AgentSessionRecord[] | undefined,
  next: readonly AgentSessionRecord[],
): Promise<void> => {
  if (previous !== undefined && taskSessionRecordsKey(previous) === taskSessionRecordsKey(next)) {
    return Promise.resolve();
  }
  return invalidateTaskSessionDirectoryEntries(queryClient, workspaceId, [taskId]);
};

type DirectoryRecordFields = Pick<
  WorkspaceSession,
  | "id"
  | "externalSessionId"
  | "manualTitle"
  | "generatedTitle"
  | "archivedAt"
  | "runtimeKind"
  | "runtimeProfileId"
  | "selectedModel"
>;

/** The fields of a chat record that its directory entry and its session card show. */
const entryFieldsKey = (session: DirectoryRecordFields): string =>
  JSON.stringify([
    session.externalSessionId,
    session.manualTitle,
    session.generatedTitle,
    session.archivedAt === null,
    session.runtimeKind,
    session.runtimeProfileId ?? null,
    directoryModelKey(session.selectedModel),
  ]);

/**
 * Marks stale the picker searches after a Workspace Session record changes, and its entry when
 * a field that the entry shows changed: its title, its archive state, its runtime, or its model.
 * Activity updates leave the entry, so chips that name an active chat do not read the directory
 * again on each turn.
 */
export const invalidateWorkspaceSessionDirectoryEntry = (
  queryClient: QueryClient,
  workspaceId: string,
  previous: DirectoryRecordFields | undefined,
  session: DirectoryRecordFields,
): Promise<void> => {
  const sessionId = formatSessionId({ kind: "workspace", workspaceSessionId: session.id });
  const entryChanged =
    previous === undefined || entryFieldsKey(previous) !== entryFieldsKey(session);
  if (!entryChanged) return Promise.resolve();
  return queryClient.invalidateQueries({
    queryKey: sessionDirectoryQueryKeys.all,
    predicate: (query) => {
      if (query.queryKey[2] === "search") return true;
      if (query.queryKey[1] !== workspaceId) return false;
      const entry = queryClient.getQueryData<SessionDirectoryEntry | null>(query.queryKey);
      return (
        query.queryKey[3] === sessionId ||
        (entry?.sideChat !== undefined && formatSessionId(entry.sideChat.parent) === sessionId)
      );
    },
  });
};

const sideChatDirectoryFields = (chat: SideChat) =>
  JSON.stringify([
    chat.used,
    chat.readOnly,
    chat.kind === "workspace_session"
      ? [chat.record.runnerId, entryFieldsKey(chat.record)]
      : [
          chat.title,
          ...chat.records.map(
            ({ runnerId, runtimeKind, runtimeProfileId, externalSessionId, selectedModel }) => [
              runnerId,
              runtimeKind,
              runtimeProfileId,
              externalSessionId,
              selectedModel,
            ],
          ),
        ],
  ]);

/** An owner event can change a title or move a task to another active native session. */
export const invalidateSideChatDirectory = (
  queryClient: QueryClient,
  workspaceId: string,
  previous: SideChat | undefined,
  current: SideChat | null,
  id: string,
  searchable = true,
): Promise<void> => {
  if (previous && current && sideChatDirectoryFields(previous) === sideChatDirectoryFields(current))
    return Promise.resolve();
  const ids = new Set<string>();
  for (const chat of [previous, current]) {
    if (!chat) continue;
    if (chat.kind === "workspace_session") {
      ids.add(formatSessionId({ kind: "workspace", workspaceSessionId: chat.record.id }));
    } else {
      for (const record of chat.records) {
        ids.add(
          formatSessionId({
            kind: "task",
            taskId: chat.parent.taskId,
            externalSessionId: record.externalSessionId,
          }),
        );
      }
    }
  }
  return queryClient.invalidateQueries({
    queryKey: sessionDirectoryQueryKeys.all,
    predicate: ({ queryKey }) => {
      if (queryKey[2] === "search") return searchable;
      if (queryKey[1] !== workspaceId) return false;
      if (ids.has(String(queryKey[3]))) return true;
      // A linked chat can be cached without opening its workspace inventory.
      return queryClient.getQueryData<SessionDirectoryEntry | null>(queryKey)?.sideChat?.id === id;
    },
  });
};

/** Marks every directory read stale, after a stream gap. */
export const invalidateSessionDirectory = (queryClient: QueryClient): Promise<void> =>
  queryClient.invalidateQueries({ queryKey: sessionDirectoryQueryKeys.all });

/**
 * True when the host serves session mentions, session link chips, and the session tools. Composers
 * read it through their session mention scope.
 */
export const useSessionMentionsAvailable = (): boolean =>
  useHostCapability(REMOTE_SESSION_MENTIONS_CAPABILITY);

export type SessionDirectoryLookup =
  | { status: "loading" }
  | { status: "available"; entry: SessionDirectoryEntry }
  | { status: "unavailable" }
  | { status: "error"; error: string };

/** The lookup state of one entry read: loading, the entry, not available, or a failed read. */
export const lookupOfEntryRead = (read: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data: SessionDirectoryEntry | null | undefined;
}): SessionDirectoryLookup => {
  if (read.isPending) return { status: "loading" };
  if (read.isError) return { status: "error", error: errorMessage(read.error) };
  return read.data ? { status: "available", entry: read.data } : { status: "unavailable" };
};

/**
 * The current entry of a session that a chip, a link, or a sender label names. A session that no
 * longer exists, or whose workspace is not open in this client, is not available.
 */
export const useSessionDirectoryEntry = (address: SessionKey | null): SessionDirectoryLookup => {
  const queryClient = useQueryClient();
  const available = useSessionMentionsAvailable();
  const workspaces = useQuery({ ...workspaceListQueryOptions(), enabled: available && !!address });
  const workspaceOpen =
    address !== null &&
    workspaces.data?.some((workspace) => workspace.workspaceId === address.workspaceId) === true;
  const entry = useQuery(
    address !== null && available && workspaceOpen
      ? sessionEntryQueryOptions(queryClient, address)
      : skippedQueryOptions<SessionDirectoryEntry | null>({
          queryKey: [...sessionDirectoryQueryKeys.all, "entry", SKIPPED_QUERY_KEY_SEGMENT],
          staleTime: Number.POSITIVE_INFINITY,
        }),
  );
  if (!available || address === null) return { status: "unavailable" };
  if (workspaces.isPending) return { status: "loading" };
  if (workspaces.isError) return { status: "error", error: errorMessage(workspaces.error) };
  if (!workspaceOpen) return { status: "unavailable" };
  return lookupOfEntryRead(entry);
};
