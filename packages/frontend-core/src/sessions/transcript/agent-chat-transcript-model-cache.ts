import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { areSessionMessagesSameRevision } from "../agent-orchestrator/support/messages";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";
import type { AgentChatTranscriptModel } from "./agent-chat-transcript-model";

/**
 * The built transcripts that stay in memory. Their rows share the message objects of the session
 * store, so an entry costs little, and a chat that opens again shows its rows at once.
 */
export const MAX_CACHED_TRANSCRIPTS = 24;

/** The chats that desktop keeps mounted. A mounted chat costs far more than a cached transcript. */
export const MAX_MOUNTED_CHATS = 6;

export type TranscriptModelCacheEntry = AgentChatTranscriptModel & {
  session: AgentChatTranscriptSession;
  // Queried history has no live baseline and must stay outside store updates.
  baseline: AgentChatTranscriptSession["messages"] | null;
  lifetime: symbol | null;
  showThinkingMessages: boolean;
};

export type TranscriptModelCache = Map<string, TranscriptModelCacheEntry>;

export type TranscriptModelCacheLookup = {
  current: TranscriptModelCacheEntry | null;
  latest: TranscriptModelCacheEntry | null;
};

export const createTranscriptModelCache = (): TranscriptModelCache =>
  new Map<string, TranscriptModelCacheEntry>();

export const writeTranscriptModelCacheEntry = ({
  session,
  showThinkingMessages,
  transcriptModel,
  cache,
  touch = true,
  baseline = null,
  lifetime = null,
}: {
  session: AgentChatTranscriptSession;
  showThinkingMessages: boolean;
  transcriptModel: AgentChatTranscriptModel;
  cache: TranscriptModelCache;
  touch?: boolean;
  baseline?: AgentChatTranscriptSession["messages"] | null;
  lifetime?: symbol | null;
}): void => {
  const cacheKey = transcriptModelCacheKey(agentSessionIdentityKey(session), showThinkingMessages);
  const entry = {
    ...transcriptModel,
    session,
    baseline,
    lifetime,
    showThinkingMessages,
  };
  if (touch) {
    touchEntry(cache, cacheKey, entry);
  } else if (cache.has(cacheKey)) {
    cache.set(cacheKey, entry);
  }
};

export const readTranscriptModelCache = ({
  session,
  showThinkingMessages,
  cache,
  touchCurrent = false,
  lifetime = null,
}: {
  session: AgentChatTranscriptSession;
  showThinkingMessages: boolean;
  cache: TranscriptModelCache;
  touchCurrent?: boolean;
  lifetime?: symbol | null;
}): TranscriptModelCacheLookup => {
  const cacheKey = transcriptModelCacheKey(agentSessionIdentityKey(session), showThinkingMessages);
  const cacheEntry = cache.get(cacheKey);
  if (!cacheEntry || cacheEntry.lifetime !== lifetime) {
    return { current: null, latest: null };
  }

  const isCurrent = areSessionMessagesSameRevision(cacheEntry.session, session);

  if (isCurrent && touchCurrent) {
    touchEntry(cache, cacheKey, cacheEntry);
  }
  return {
    current: isCurrent ? cacheEntry : null,
    latest: cacheEntry,
  };
};

/** The cache key of one session transcript with or without thinking messages. */
export const transcriptModelCacheKey = (
  sessionKey: string,
  showThinkingMessages: boolean,
): string => `${sessionKey}:${showThinkingMessages ? "thinking:on" : "thinking:off"}`;

const touchEntry = (
  cache: TranscriptModelCache,
  cacheKey: string,
  entry: TranscriptModelCacheEntry,
): void => {
  cache.delete(cacheKey);
  cache.set(cacheKey, entry);

  while (cache.size > MAX_CACHED_TRANSCRIPTS) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    cache.delete(oldestKey);
  }
};
