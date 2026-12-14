import { useHostRuntimeProfiles } from "../session-contexts";
import {
  sessionDirectoryContextSessionId,
  type SessionDirectoryEntry,
  type SessionDirectorySearchContext,
} from "@openducktor/contracts";
import { type QueryClient, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type {
  AgentChatComposerDraft,
  AgentChatComposerSegment,
} from "../../drafts/agent-chat-composer-draft";
import { resolvePastedSessionLinks } from "../../drafts/session-link-paste";
import { errorMessage } from "../../lib/errors";
import {
  lookupOfEntryRead,
  matchesSessionDirectorySearchScope,
  sessionDirectoryContextKey,
  sessionDirectoryQueryKeys,
  sessionDirectorySearchQueryOptions,
  sessionEntryQueryOptions,
  supportsSessionDirectoryContext,
  useSessionMentionsAvailable,
} from "../../queries/session-directory";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "../../queries/skipped-query";
import {
  type SessionChipDisplays,
  sessionChipOfLookup,
  sessionChipRuntime,
} from "../session-directory-presentation";

const SESSION_MENTION_MENU_LIMIT = 5;
/** The `@` menu waits this long after the last key, as it does before a file search. */
const SESSION_SEARCH_DEBOUNCE_MS = 100;
const SESSION_SEARCH_FAILED_MESSAGE = "Failed to search sessions.";

/**
 * The workspace of a composer, the OpenDucktor session ID that it sends to (if any), and the
 * search context used for `@` session autocomplete ranking. A composer gets one only when the host
 * serves session mentions.
 */
export type SessionMentionScope = {
  workspaceId: string;
  currentSessionId: string | null;
  context: SessionDirectorySearchContext | null;
};

/**
 * The session mention scope of a composer, or null when the host has no session mentions or no
 * workspace is set. It is the only check of the capability that composers make. `current` names
 * the task or session context of the composer, or null for a new chat draft.
 */
export const useSessionMentionScope = (
  workspaceId: string | null,
  current: SessionDirectorySearchContext | null,
): SessionMentionScope | null => {
  const available = useSessionMentionsAvailable();
  const kind = current?.kind ?? null;
  const taskId = current?.kind === "task" ? current.taskId.trim() : null;
  const externalSessionId =
    current?.kind === "task" ? current.externalSessionId?.trim() || null : null;
  const workspaceSessionId =
    current?.kind === "workspace" ? current.workspaceSessionId.trim() : null;
  return useMemo(() => {
    if (!available || workspaceId === null) return null;
    let context: SessionDirectorySearchContext | null = null;
    if (kind === "task" && taskId) {
      context =
        externalSessionId !== null
          ? { kind: "task", taskId, externalSessionId }
          : { kind: "task", taskId };
    } else if (kind === "workspace" && workspaceSessionId) {
      context = { kind: "workspace", workspaceSessionId };
    }
    return {
      workspaceId,
      currentSessionId: sessionDirectoryContextSessionId(context),
      context,
    };
  }, [available, externalSessionId, kind, taskId, workspaceId, workspaceSessionId]);
};

/** The sessions that the `@` menu offers for a query, and whether they load or failed. */
export type SessionMentionResults = {
  entries: readonly SessionDirectoryEntry[];
  error: string | null;
  isPending: boolean;
};

const NO_SESSION_RESULTS: SessionMentionResults = { entries: [], error: null, isPending: false };

const SKIPPED_SESSION_SEARCH_OPTIONS = skippedQueryOptions<SessionDirectoryEntry[]>({
  queryKey: [...sessionDirectoryQueryKeys.all, "search", SKIPPED_QUERY_KEY_SEGMENT],
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * Debounces typed queries within one composer scope, settles bare `@` (`""`) immediately so
 * same-context sessions appear right away, and clears immediately on scope change or close.
 */
const useScopedSettledQuery = (
  scopeKey: string | null,
  activeQuery: string | null,
): string | null => {
  const [settled, setSettled] = useState<{ scopeKey: string; query: string } | null>(() =>
    scopeKey !== null && activeQuery !== null ? { scopeKey, query: activeQuery } : null,
  );
  useEffect(() => {
    if (scopeKey === null || activeQuery === null) {
      setSettled(null);
      return;
    }
    if (activeQuery.length === 0) {
      setSettled({ scopeKey, query: "" });
      return;
    }
    const timer = setTimeout(
      () => setSettled({ scopeKey, query: activeQuery }),
      SESSION_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [activeQuery, scopeKey]);
  if (activeQuery === null || scopeKey === null) return null;
  if (activeQuery.length === 0) return "";
  if (settled?.scopeKey !== scopeKey) return null;
  return settled.query;
};

const filterMentionEntries = (
  entries: readonly SessionDirectoryEntry[] | undefined,
  workspaceId: string | undefined,
  currentSessionId: string | null,
  currentContextOnly: boolean,
): SessionDirectoryEntry[] =>
  (entries ?? [])
    .filter(
      (entry) =>
        (entry.address.workspaceId !== workspaceId || entry.sessionId !== currentSessionId) &&
        (!currentContextOnly || entry.inCurrentContext === true),
    )
    .slice(0, SESSION_MENTION_MENU_LIMIT);

const resolveActiveMentionQuery = (
  scope: SessionMentionScope | null,
  query: string | null,
  supportsContext: boolean,
): string | null => {
  if (scope === null || query === null) return null;
  if (query.length > 0) return query;
  return scope.context !== null && supportsContext ? query : null;
};

const sessionMentionSearchOptions = (
  queryClient: QueryClient,
  scope: SessionMentionScope | null,
  settledQuery: string | null,
  contextKey: string | null,
) => {
  if (scope === null || settledQuery === null) return SKIPPED_SESSION_SEARCH_OPTIONS;
  return {
    ...sessionDirectorySearchQueryOptions(
      queryClient,
      scope.workspaceId,
      settledQuery,
      scope.context,
    ),
    placeholderData: (
      previousData: SessionDirectoryEntry[] | undefined,
      previousQuery: { readonly queryKey: readonly unknown[] } | undefined,
    ) =>
      previousQuery &&
      contextKey !== null &&
      matchesSessionDirectorySearchScope(previousQuery.queryKey, scope.workspaceId, contextKey)
        ? previousData
        : undefined,
  };
};

/**
 * The sessions that the `@` menu offers for the query: at most 5, ranked for the current composer
 * context, without the current session. A bare `@` proposes only sessions from the current task or
 * chat family on hosts that support context ranking; a null scope or null query offers none.
 * Typed queries wait as long as a file search after the last key, keeping previous rows only for
 * the same composer context while the next query loads.
 */
export const useSessionMentionResults = (
  scope: SessionMentionScope | null,
  query: string | null,
): SessionMentionResults => {
  const queryClient = useQueryClient();
  const supportsContext = supportsSessionDirectoryContext(queryClient);
  const contextKey = scope === null ? null : sessionDirectoryContextKey(scope.context);
  const scopeKey = scope === null ? null : `${scope.workspaceId}\0${contextKey}`;
  const activeQuery = resolveActiveMentionQuery(scope, query, supportsContext);
  const currentContextOnly = activeQuery === "";
  const settledQuery = useScopedSettledQuery(scopeKey, activeQuery);
  const search = useQuery(
    sessionMentionSearchOptions(queryClient, scope, settledQuery, contextKey),
  );
  const currentSessionId = scope?.currentSessionId ?? null;
  const entries = useMemo(
    () =>
      filterMentionEntries(search.data, scope?.workspaceId, currentSessionId, currentContextOnly),
    [currentContextOnly, currentSessionId, scope?.workspaceId, search.data],
  );
  if (activeQuery === null) return NO_SESSION_RESULTS;
  return {
    entries,
    error: search.error
      ? `${SESSION_SEARCH_FAILED_MESSAGE} ${errorMessage(search.error)}`.trim()
      : null,
    isPending: settledQuery !== activeQuery || search.isPending || search.isPlaceholderData,
  };
};

const sessionMentionsOf = (draft: AgentChatComposerDraft) =>
  draft.segments.flatMap((segment) => (segment.kind === "session_mention" ? [segment] : []));

/**
 * The display of each session chip of a draft, by segment ID: its current title, or that it is not
 * available, also after a failed read. A null scope reads nothing. The record keeps its identity
 * while no title or availability changes, so it can be a dependency.
 */
const useSessionChipDisplays = (
  scope: SessionMentionScope | null,
  draft: AgentChatComposerDraft,
): SessionChipDisplays => {
  const queryClient = useQueryClient();
  const profiles = useHostRuntimeProfiles();
  const mentions = sessionMentionsOf(draft);
  // The query client shares the structure of an equal result, so the record stays the same.
  return useQueries({
    queries: mentions.map(({ session }) => ({
      ...sessionEntryQueryOptions(queryClient, session),
      enabled: scope !== null,
    })),
    combine: (results) =>
      Object.fromEntries(
        results.flatMap((result, index) => {
          const mention = mentions[index];
          if (mention === undefined || result.isPending) return [];
          const { label, status, entry } = sessionChipOfLookup(
            lookupOfEntryRead(result),
            mention.label,
          );
          return [
            [
              mention.id,
              {
                label,
                unavailable: status === "unavailable",
                ...(entry?.sideChat && { runtime: sessionChipRuntime(entry, profiles) }),
              },
            ],
          ];
        }),
      ),
  });
};

/** What a composer with session mentions can do with its draft. */
export type SessionMentionSource = {
  /**
   * The pasted text with its session links as chips, or null when no link converts. It rejects
   * when the directory read fails. Null without a scope.
   */
  resolvePastedText: ((text: string) => Promise<AgentChatComposerSegment[] | null>) | null;
  /** The display of each session chip of the draft that has loaded, by segment ID. */
  chipDisplays: SessionChipDisplays;
};

/**
 * The paste conversion and the chip displays of a composer. A null scope, from a host without
 * session mentions, converts no link and reads no entry.
 */
export const useSessionMentionSource = (
  scope: SessionMentionScope | null,
  draft: AgentChatComposerDraft,
): SessionMentionSource => {
  const queryClient = useQueryClient();
  const chipDisplays = useSessionChipDisplays(scope, draft);
  const resolvePastedText = useMemo(
    () =>
      scope === null
        ? null
        : (text: string) => resolvePastedSessionLinks({ queryClient, ...scope, text }),
    [queryClient, scope],
  );
  return { resolvePastedText, chipDisplays };
};
