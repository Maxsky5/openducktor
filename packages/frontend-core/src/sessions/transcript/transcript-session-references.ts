import {
  formatSessionId,
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  type SessionAddress,
  type SessionKey,
  type WorkflowIcon,
} from "@openducktor/contracts";
import { type QueryClient, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useLayoutEffect, useMemo, useRef } from "react";
import { connectionOf } from "../../connection/client-connection";
import {
  lookupOfEntryRead,
  type SessionDirectoryLookup,
  sessionEntryQueryOptions,
  useSessionMentionsAvailable,
} from "../../queries/session-directory";
import { workflowCatalogQueryOptions } from "../../queries/workflows";
import { workspaceListQueryOptions } from "../../queries/workspace";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { buildUserMessageContent } from "../messages/agent-chat-user-message-content";
import { findSessionLinks } from "../messages/session-links";
import { readSessionToolLine, sessionToolTargetKey } from "../messages/session-tool-call";
import type {
  AgentChatTranscriptModel,
  AgentChatTranscriptRow,
} from "./agent-chat-transcript-model";

const referenceId = (key: SessionKey): string => `${key.workspaceId}:${formatSessionId(key)}`;

/**
 * The sessions that a message shows as chips, read with the parsers that its views render from:
 * the session chips and the sender of a user message, the session links of an agent reply, and
 * the session that a session tool call names. A session ID resolves in `workspaceId`, as the chip
 * of a tool call resolves it.
 */
export const messageSessionReferences = (
  message: AgentChatMessage,
  workspaceId: string,
): SessionKey[] => {
  switch (message.role) {
    case "user": {
      const content = buildUserMessageContent(message);
      const keys: SessionKey[] = [];
      for (const node of content.nodes ?? []) if (node.kind === "session") keys.push(node.session);
      if (content.origin?.kind === "session" && content.origin.session !== null)
        keys.push(content.origin.session);
      return keys;
    }
    case "assistant":
      return findSessionLinks(message.content).map((link) => link.address);
    case "tool": {
      if (message.meta?.kind !== "tool") return [];
      const target = readSessionToolLine(message.meta)?.target ?? null;
      const key = target === null ? null : sessionToolTargetKey(target, workspaceId);
      return key === null ? [] : [key];
    }
    default:
      return [];
  }
};

type CachedReferences = { workspaceId: string; keys: SessionKey[] };
const referencesByMessage = new WeakMap<AgentChatMessage, CachedReferences>();

/** `messageSessionReferences`, read once for each message object and workspace. */
const cachedMessageReferences = (message: AgentChatMessage, workspaceId: string): SessionKey[] => {
  const cached = referencesByMessage.get(message);
  if (cached?.workspaceId === workspaceId) return cached.keys;
  const keys = messageSessionReferences(message, workspaceId);
  referencesByMessage.set(message, { workspaceId, keys });
  return keys;
};

const rowReferences = (row: AgentChatTranscriptRow, workspaceId: string): SessionKey[] =>
  row.kind === "message" ? cachedMessageReferences(row.message, workspaceId) : [];

/** Slices the rows of a model to `[start, end)`, adjusting turn and user message anchor indexes. */
const sliceModelRows = <Model extends AgentChatTranscriptModel>(
  model: Model,
  start: number,
  end: number,
): Model =>
  start === 0 && end === model.rows.length
    ? model
    : {
        ...model,
        rows: model.rows.slice(start, end),
        turnAnchors: model.turnAnchors.flatMap((anchor) =>
          anchor.endRowExclusive <= start || anchor.startRow >= end
            ? []
            : [
                {
                  ...anchor,
                  startRow: Math.max(0, anchor.startRow - start),
                  endRowExclusive: Math.min(end, anchor.endRowExclusive) - start,
                },
              ],
        ),
        userMessageAnchors: model.userMessageAnchors.flatMap((anchor) =>
          anchor.rowIndex < start || anchor.rowIndex >= end
            ? []
            : [{ ...anchor, rowIndex: anchor.rowIndex - start }],
        ),
      };

/**
 * The sessions that a transcript names, as its gate read them: the session chips of the transcript
 * read them here, with no read of their own. `lookupOf` is null for a session that the transcript
 * does not name, such as a chip of a queued message, which reads its session itself.
 */
export type TranscriptSessions = {
  lookupOf: (session: SessionKey | SessionAddress) => SessionDirectoryLookup | null;
  roleIconOf: (role: string | null) => WorkflowIcon | undefined;
};

/** The sessions of the transcript around a chip, or null outside a transcript. */
export const TranscriptSessionsContext = createContext<TranscriptSessions | null>(null);

/** The sessions of the transcript around a chip, or null outside a transcript. */
export const useTranscriptSessions = (): TranscriptSessions | null =>
  use(TranscriptSessionsContext);

/** Each session of these reference lists, one time. */
const uniqueReferences = (lists: readonly SessionKey[][]): SessionKey[] => {
  const unique = new Map<string, SessionKey>();
  for (const keys of lists) for (const key of keys) unique.set(referenceId(key), key);
  return [...unique.values()];
};

/**
 * Reads the directory entries of the sessions that loaded messages name, with the workspace list
 * and the workflow catalog that their chips read. The history query waits for it, so the first
 * render of a transcript shows each chip in its final state and needs no second render. A failed
 * read stays in its query, where the chip shows the failure.
 */
export const loadMessageSessions = async (
  queryClient: QueryClient,
  workspaceId: string,
  messages: readonly AgentChatMessage[],
): Promise<void> => {
  const references = uniqueReferences(
    messages.map((message) => cachedMessageReferences(message, workspaceId)),
  );
  if (references.length === 0) return;
  const host = connectionOf(queryClient).host;
  if (host.hasCapability?.(REMOTE_SESSION_MENTIONS_CAPABILITY) === false) return;
  const readEntries = async (): Promise<void> => {
    const workspaces = await queryClient.ensureQueryData(workspaceListQueryOptions());
    const open = new Set(workspaces.map(({ workspaceId: id }) => id));
    await Promise.allSettled(
      references
        .filter((key) => open.has(key.workspaceId))
        .map((key) => queryClient.fetchQuery(sessionEntryQueryOptions(queryClient, key))),
    );
  };
  const needsCatalog = references.some((key) => key.kind === "task");
  await Promise.allSettled([
    readEntries(),
    needsCatalog ? queryClient.ensureQueryData(workflowCatalogQueryOptions()) : null,
  ]);
};

type ShownRowRange = { readonly start: number; readonly end: number };

/**
 * The visible `[start, end)` range of rows. The first rows show together, so the transcript opens
 * at its final layout. Later appended rows show in order, newly prepended earlier pages wait until
 * their session references resolve without hiding already-shown rows, and a row that showed stays.
 */
const shownRowRange = (
  rows: readonly AgentChatTranscriptRow[],
  shownRowKeys: ReadonlySet<string> | null,
  isReady: (row: AgentChatTranscriptRow) => boolean,
): ShownRowRange => {
  if (shownRowKeys === null || shownRowKeys.size === 0) {
    return rows.every(isReady) ? { start: 0, end: rows.length } : { start: 0, end: 0 };
  }
  const firstShownIndex = rows.findIndex((row) => shownRowKeys.has(row.key));
  if (firstShownIndex < 0) {
    return rows.every(isReady) ? { start: 0, end: rows.length } : { start: 0, end: 0 };
  }
  let prefixReady = true;
  for (let index = 0; index < firstShownIndex; index += 1) {
    const row = rows[index];
    if (row && !isReady(row)) {
      prefixReady = false;
      break;
    }
  }
  const start = prefixReady ? 0 : firstShownIndex;
  let end = firstShownIndex;
  for (let index = firstShownIndex; index < rows.length; index += 1) {
    const row = rows[index];
    if (row && !shownRowKeys.has(row.key) && !isReady(row)) break;
    end = index + 1;
  }
  return { start, end };
};

type EntryRead = Parameters<typeof lookupOfEntryRead>[0];

export type TranscriptSessionGate<Model> = {
  /** The model with the rows that may show: each of their session chips shows its final state. */
  model: Model;
  /** True while the first rows of the session wait for their sessions. */
  waiting: boolean;
  /** The sessions that the rows name, for `TranscriptSessionsContext`. */
  sessions: TranscriptSessions;
};

/**
 * Makes each session chip of a transcript show its final title and icon in its first frame, so
 * no line of the transcript moves when a session loads. A row shows only after the directory
 * entries of the sessions that it names have loaded, with the workflow catalog that gives the
 * role icon of a task session. The first rows of a session show together; until then the
 * transcript waits. Later rows show in order, each when its sessions have loaded, and a row that
 * shows never hides again. A session of a workspace that is not open needs no read, because its
 * chip shows as not available.
 */
export const useTranscriptSessionGate = <Model extends AgentChatTranscriptModel>({
  model,
  workspaceId,
  loadKey,
}: {
  model: Model;
  workspaceId: string | null;
  loadKey: string | null;
}): TranscriptSessionGate<Model> => {
  const queryClient = useQueryClient();
  const available = useSessionMentionsAvailable();
  const { rows } = model;
  const references = useMemo(
    () =>
      available && workspaceId !== null
        ? uniqueReferences(rows.map((row) => rowReferences(row, workspaceId)))
        : [],
    [available, rows, workspaceId],
  );
  const hasReferences = references.length > 0;
  const workspaces = useQuery({ ...workspaceListQueryOptions(), enabled: hasReferences });
  const openWorkspaceIds = new Set(workspaces.data?.map(({ workspaceId: id }) => id));
  const openReferences = references.filter((key) => openWorkspaceIds.has(key.workspaceId));
  // `combine` keeps the reads the same object until one of them changes, so the chips that read
  // them through `TranscriptSessionsContext` render again only for a change.
  const entries = useQueries({
    queries: openReferences.map((key) => sessionEntryQueryOptions(queryClient, key)),
    combine: (results): EntryRead[] =>
      results.map(({ isPending, isError, error, data }) => ({ isPending, isError, error, data })),
  });
  const pendingIds = new Set(
    openReferences.flatMap((key, index) => (entries[index]?.isPending ? [referenceId(key)] : [])),
  );
  const needsCatalog = references.some((key) => key.kind === "task");
  const catalog = useQuery({ ...workflowCatalogQueryOptions(), enabled: needsCatalog });
  const roles = catalog.data?.roles;
  const openIds = openReferences.map(referenceId).join("\n");
  const workspaceIds = [...openWorkspaceIds].join("\n");
  const sessions = useMemo<TranscriptSessions>(() => {
    const reads = new Map(openIds.split("\n").map((id, index) => [id, entries[index]]));
    const open = new Set(workspaceIds.split("\n"));
    const named = new Set(references.map(referenceId));
    return {
      lookupOf: (session) => {
        const id = referenceId(session);
        if (!named.has(id)) return null;
        if (!open.has(session.workspaceId)) return { status: "unavailable" };
        const read = reads.get(id);
        return read ? lookupOfEntryRead(read) : null;
      },
      roleIconOf: (role) =>
        role === null ? undefined : roles?.find(({ id }) => id === role)?.icon,
    };
  }, [entries, openIds, references, roles, workspaceIds]);
  const workspacesPending = hasReferences && workspaces.isPending;
  const catalogPending = needsCatalog && catalog.isPending;

  const shown = useRef<{ loadKey: string | null; rowKeys: ReadonlySet<string> }>({
    loadKey: null,
    rowKeys: new Set(),
  });
  const shownRowKeys = shown.current.loadKey === loadKey ? shown.current.rowKeys : null;
  const isReady = (row: AgentChatTranscriptRow): boolean => {
    if (!available || workspaceId === null) return true;
    const keys = rowReferences(row, workspaceId);
    if (keys.length === 0) return true;
    if (workspacesPending) return false;
    if (catalogPending && keys.some((key) => key.kind === "task")) return false;
    return keys.every((key) => !pendingIds.has(referenceId(key)));
  };
  const { start, end } = shownRowRange(rows, shownRowKeys, isReady);
  const gatedModel = useMemo(() => sliceModelRows(model, start, end), [end, model, start]);
  useLayoutEffect(() => {
    if (gatedModel.rows.length === 0) return;
    const previous = shown.current.loadKey === loadKey ? shown.current.rowKeys : new Set<string>();
    const rowKeys = new Set(previous);
    for (const row of gatedModel.rows) rowKeys.add(row.key);
    shown.current = { loadKey, rowKeys };
  }, [gatedModel, loadKey]);
  return { model: gatedModel, waiting: rows.length > 0 && gatedModel.rows.length === 0, sessions };
};
