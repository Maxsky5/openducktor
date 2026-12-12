import {
  formatSessionId,
  parseSessionId,
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  type SessionDirectoryEntry,
  type SideChat,
  type SessionKey,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { useHostCapability } from "../connection/use-host-capability";
import { errorMessage } from "../lib/errors";
import { loadSessionDirectoryEntry, sideChatDirectoryInput } from "./session-directory-entry-batch";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";
import { workspaceListQueryOptions } from "./workspace";

/** The picker asks for one more entry, so it can drop the current session and keep 5 rows. */
const SESSION_SEARCH_LIMIT = 6;
const SESSION_SEARCH_STALE_TIME_MS = 30_000;

export const sessionDirectoryQueryKeys = {
  all: ["session-directory"] as const,
  workspace: (workspaceId: string) => ["session-directory", workspaceId] as const,
  search: (workspaceId: string, query: string) =>
    ["session-directory", workspaceId, "search", query] as const,
  entry: (workspaceId: string, sessionId: string) =>
    ["session-directory", workspaceId, "entry", sessionId] as const,
};

/**
 * Sessions of every open workspace that match the text, best matches first, and the sessions of
 * `workspaceId` first among equal matches. Archived chats are not here.
 */
export const sessionDirectorySearchQueryOptions = (
  queryClient: QueryClient,
  workspaceId: string,
  query: string,
) =>
  queryOptions<SessionDirectoryEntry[]>({
    queryKey: sessionDirectoryQueryKeys.search(workspaceId, query),
    queryFn: async () =>
      (
        await connectionHost(queryClient).sessionDirectoryList({
          workspaceId,
          query,
          ...sideChatDirectoryInput(queryClient),
          allWorkspaces: true,
          order: "relevance",
          limit: SESSION_SEARCH_LIMIT,
        })
      ).entries,
    staleTime: SESSION_SEARCH_STALE_TIME_MS,
  });

/**
 * The directory entry of one session, or null when the session no longer exists. An address of an
 * earlier member of a runtime handoff chain gives the entry of the active session. Task and
 * Workspace Session events invalidate it.
 */
export const sessionEntryQueryOptions = (queryClient: QueryClient, address: SessionKey) => {
  const sessionId = formatSessionId(address);
  return queryOptions<SessionDirectoryEntry | null>({
    queryKey: sessionDirectoryQueryKeys.entry(address.workspaceId, sessionId),
    queryFn: () => loadSessionDirectoryEntry(queryClient, address.workspaceId, sessionId),
    staleTime: Number.POSITIVE_INFINITY,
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

type DirectoryRecordFields = Pick<
  WorkspaceSession,
  | "id"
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
    session.manualTitle,
    session.generatedTitle,
    session.archivedAt === null,
    session.runtimeKind,
    session.runtimeProfileId ?? null,
    session.selectedModel?.providerId ?? null,
    session.selectedModel?.modelId ?? null,
    session.selectedModel?.variant ?? null,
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
): Promise<void> => {
  if (previous && current && sideChatDirectoryFields(previous) === sideChatDirectoryFields(current))
    return Promise.resolve();
  const ids = new Set<string>();
  for (const chat of [previous, current]) {
    if (!chat) continue;
    if (chat.kind === "workspace_session") {
      ids.add(formatSessionId({ kind: "workspace", workspaceSessionId: chat.record.id }));
    } else if (chat.parent.kind === "task_session") {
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
      if (queryKey[2] === "search") return true;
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
