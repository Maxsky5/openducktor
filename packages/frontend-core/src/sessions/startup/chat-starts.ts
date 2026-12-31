import { resolveRuntimeProfileId } from "@openducktor/contracts";
import { type AgentModelSelection, isSameSelection } from "@openducktor/core";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import { createListeners } from "../../lib/listeners";

/** A chat that starts a session now, from its send until the start ends. */
export type ChatStart = {
  readonly firstMessage: AgentChatComposerDraft;
  /** The model of the send. The start keeps it, also while the files of the message upload. */
  readonly model: AgentModelSelection | null;
};

/**
 * The session starts of the chats of one connection, by the key of the chat. Any view of a chat can
 * show its start and choose the model of the next message, also when the user left the page.
 */
export type ChatStarts = {
  /** Returns the function that ends the start. It drops a choice that no session took. */
  begin: (chatKey: string, start: ChatStart) => () => void;
  /** The running start, or null. */
  get: (chatKey: string) => ChatStart | null;
  /** The model that the chat shows: the one chosen for its next message, or the one of the start. */
  shownModel: (chatKey: string) => AgentModelSelection | null;
  /** Returns false when the session of the running start cannot use the model. */
  chooseModel: (chatKey: string, model: AgentModelSelection) => boolean;
  /** Returns the choice that the session does not have yet, so only one place gives it. */
  takeModel: (chatKey: string) => AgentModelSelection | null;
  subscribe: (listener: () => void) => () => void;
};

/** True when a session that starts with `sent` can use `next`. A session keeps its runtime profile. */
const usesSameRuntime = (sent: AgentModelSelection, next: AgentModelSelection): boolean =>
  sent.runtimeKind !== undefined &&
  next.runtimeKind === sent.runtimeKind &&
  resolveRuntimeProfileId(sent.runtimeKind, next.runtimeProfileId) ===
    resolveRuntimeProfileId(sent.runtimeKind, sent.runtimeProfileId);

export const createChatStarts = (): ChatStarts => {
  /** `sessionModel` is the model of the session after its first message. */
  const starts = new Map<string, { start: ChatStart; sessionModel: AgentModelSelection | null }>();
  // The user can also choose after the start ended and before its session is loaded.
  const chosenModels = new Map<string, AgentModelSelection>();
  const { subscribe, notify } = createListeners();
  const sessionModelOf = (chatKey: string): AgentModelSelection | null =>
    starts.get(chatKey)?.sessionModel ?? null;
  return {
    begin: (chatKey, start) => {
      starts.set(chatKey, { start, sessionModel: start.model });
      chosenModels.delete(chatKey);
      notify();
      return () => {
        if (starts.get(chatKey)?.start !== start) return;
        starts.delete(chatKey);
        chosenModels.delete(chatKey);
        notify();
      };
    },
    get: (chatKey) => starts.get(chatKey)?.start ?? null,
    shownModel: (chatKey) => chosenModels.get(chatKey) ?? sessionModelOf(chatKey),
    chooseModel: (chatKey, model) => {
      const current = sessionModelOf(chatKey);
      if (current && !usesSameRuntime(current, model)) return false;
      chosenModels.set(chatKey, model);
      notify();
      return true;
    },
    takeModel: (chatKey) => {
      const chosen = chosenModels.get(chatKey);
      if (!chosen) return null;
      const current = sessionModelOf(chatKey);
      const running = starts.get(chatKey);
      if (running) running.sessionModel = chosen;
      chosenModels.delete(chatKey);
      notify();
      return current && isSameSelection(current, chosen) ? null : chosen;
    },
    subscribe,
  };
};
