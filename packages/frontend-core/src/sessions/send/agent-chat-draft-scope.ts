import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";

export type AgentChatDraftPersistence = {
  /** Equivalent adapter wrappers must share this key; different persistence targets must not. */
  targetKey: string;
  hydrate: () => AgentChatComposerDraft;
  set: (draft: AgentChatComposerDraft) => number;
  readVersion: () => number | null;
  clear: (options?: { onlyIfVersion?: number | null }) => boolean;
  /** Fires when the backing store mutates the composer draft outside local editor commits. */
  subscribeExternalChange?: (listener: () => void) => () => void;
  /** Reads the latest stored draft, applies an external update, and notifies subscribers. */
  updateExternal?: (
    updater: (current: AgentChatComposerDraft) => AgentChatComposerDraft | null,
  ) => boolean;
  flush: () => Promise<void>;
  subscribeCleared?: (onClear: () => void) => () => void;
};

export type AgentChatDraftScope = {
  key: string;
  persistence: AgentChatDraftPersistence;
  /** The scope of the draft whose first message started this session. */
  startedFromKey?: string | undefined;
};
