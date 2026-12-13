import { useHostRuntimeProfiles } from "../session-contexts";
import {
  formatSessionId,
  type ParsedSessionId,
  type SessionDirectoryEntry,
} from "@openducktor/contracts";
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type {
  AgentChatComposerDraft,
  AgentChatComposerSegment,
} from "../../drafts/agent-chat-composer-draft";
import { resolvePastedSessionLinks } from "../../drafts/session-link-paste";
import { errorMessage } from "../../lib/errors";
import {
  lookupOfEntryRead,
  sessionDirectoryQueryKeys,
  sessionDirectorySearchQueryOptions,
  sessionEntryQueryOptions,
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
 * The workspace of a composer and the OpenDucktor session ID that it sends to, if any. A composer
 * gets one only when the host serves session mentions.
 */
export type SessionMentionScope = { workspaceId: string; currentSessionId: string | null };

/**
 * The session mention scope of a composer, or null when the host has no session mentions or no
 * workspace is set. It is the only check of the capability that composers make. `current` names
 * the session that the composer sends to, or null for a new chat.
 */
export const useSessionMentionScope = (
  workspaceId: string | null,
  current: ParsedSessionId | null,
): SessionMentionScope | null => {
  const available = useSessionMentionsAvailable();
  const currentSessionId = current === null ? null : formatSessionId(current);
  return useMemo(
    () => (available && workspaceId !== null ? { workspaceId, currentSessionId } : null),
    [available, currentSessionId, workspaceId],
  );
};

/** The value once it has not changed for `delayMs`. */
const useSettledValue = <Value>(value: Value, delayMs: number): Value => {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, value]);
  return settled;
};

/** The sessions that the `@` menu offers for a query, and whether they load or failed. */
export type SessionMentionResults = {
  entries: readonly SessionDirectoryEntry[];
  error: string | null;
  isPending: boolean;
};

const NO_SESSION_RESULTS: SessionMentionResults = { entries: [], error: null, isPending: false };

/**
 * The sessions that the `@` menu offers for the query: at most 5, best matches first, without the
 * current session. A null scope, a null query, or a bare `@` offers none. The search waits as long
 * as a file search after the last key, and the rows of the last query stay while the next loads.
 */
export const useSessionMentionResults = (
  scope: SessionMentionScope | null,
  query: string | null,
): SessionMentionResults => {
  const queryClient = useQueryClient();
  const activeQuery = scope !== null && query !== null && query.length > 0 ? query : null;
  const settledQuery = useSettledValue(activeQuery, SESSION_SEARCH_DEBOUNCE_MS);
  const search = useQuery(
    scope !== null && settledQuery !== null
      ? {
          ...sessionDirectorySearchQueryOptions(queryClient, scope.workspaceId, settledQuery),
          placeholderData: keepPreviousData,
        }
      : skippedQueryOptions<SessionDirectoryEntry[]>({
          queryKey: [...sessionDirectoryQueryKeys.all, "search", SKIPPED_QUERY_KEY_SEGMENT],
          staleTime: Number.POSITIVE_INFINITY,
        }),
  );
  const currentSessionId = scope?.currentSessionId ?? null;
  const entries = useMemo(
    () =>
      (search.data ?? [])
        .filter(
          (entry) =>
            entry.address.workspaceId !== scope?.workspaceId ||
            entry.sessionId !== currentSessionId,
        )
        .slice(0, SESSION_MENTION_MENU_LIMIT),
    [currentSessionId, scope?.workspaceId, search.data],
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
