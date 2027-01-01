import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { useAgentChatComposerDraftState } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-draft-state";
import type { AgentChatDraftScope } from "@openducktor/frontend-core/sessions/send/agent-chat-draft-scope";
import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import { documentVisibility } from "@/features/session-navigation/document-visibility";

export type ComposerDraft = {
  /** The draft of the last render, its key, and the steps of a send. */
  state: ReturnType<typeof useAgentChatComposerDraftState>;
  /** The latest draft. It has each edit before the composer renders. */
  latestRef: RefObject<AgentChatComposerDraft>;
  change: (draft: AgentChatComposerDraft) => void;
};

/** The draft of the composer. Each change goes through `change`, so the latest draft is never behind. */
export function useComposerDraft(scope: AgentChatDraftScope): ComposerDraft {
  const state = useAgentChatComposerDraftState({ scope, visibility: documentVisibility });
  const { commitDraft, draft } = state;
  const latestRef = useRef(draft);
  useLayoutEffect(() => {
    latestRef.current = draft;
  }, [draft]);
  const change = useCallback(
    (next: AgentChatComposerDraft): void => {
      latestRef.current = next;
      commitDraft(next);
    },
    [commitDraft],
  );
  return { state, latestRef, change };
}
