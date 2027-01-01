import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import {
  draftHasMeaningfulContent,
  joinComposerDrafts,
} from "../../drafts/agent-chat-composer-message-parts";
import type {
  AgentChatDraftPersistence,
  AgentChatDraftScope,
} from "../send/agent-chat-draft-scope";
import { type AppVisibility, subscribeAppHide } from "../../platform/app-visibility";

type ComposerDraftState = {
  key: string;
  persistence: AgentChatDraftPersistence;
  draft: AgentChatComposerDraft;
};

type DraftTarget = Pick<ComposerDraftState, "key" | "persistence">;

/** Callers can pass a new wrapper for the same store on each render, so the wrapper can differ. */
const isSameTarget = (left: DraftTarget, right: DraftTarget): boolean =>
  left.key === right.key && left.persistence.targetKey === right.persistence.targetKey;

type UseAgentChatComposerDraftStateArgs = {
  scope: AgentChatDraftScope;
  /** The draft is written when the app hides, and also on unmount. */
  visibility: AppVisibility;
};

type SubmittedDraftSnapshot = ComposerDraftState & {
  version: number | null;
  /** The place of this send among all sends. */
  submitSequence: number;
};

/** The unsent messages in a draft, in the order of the user, and the newer text. */
type ReturnedMessages = {
  messages: readonly SubmittedDraftSnapshot[];
  written: AgentChatComposerDraft;
};

// Another view of the same chat can get the next unsent message, so all composers share these.
const returnedMessages = new WeakMap<AgentChatComposerDraft, ReturnedMessages>();
let submitSequence = 0;

/**
 * The composer draft with an unsent message in it. The unsent messages go in the order of the user,
 * before the text that the user wrote after them.
 */
const returnMessage = (
  current: AgentChatComposerDraft,
  message: SubmittedDraftSnapshot,
): AgentChatComposerDraft => {
  // The draft of a new session keeps its message until the host saves the session.
  if (current === message.draft) return current;
  const returned = returnedMessages.get(current);
  const messages = [...(returned?.messages ?? []), message].toSorted(
    (left, right) => left.submitSequence - right.submitSequence,
  );
  const written = returned ? returned.written : current;
  const draft = [...messages.map((sent) => sent.draft), written].reduce(joinComposerDrafts);
  returnedMessages.set(draft, { messages, written });
  return draft;
};

type UseAgentChatComposerDraftStateResult = {
  draft: AgentChatComposerDraft;
  /** Names the chat and the store of `draft`. It changes in the same render as the draft. */
  draftKey: string;
  commitDraft: (draft: AgentChatComposerDraft) => void;
  setDisplayedDraft: (draft: AgentChatComposerDraft) => void;
  createSubmittedDraftSnapshot: (draft: AgentChatComposerDraft) => SubmittedDraftSnapshot;
  clearSubmittedDraft: (snapshot: SubmittedDraftSnapshot) => void;
  restoreSubmittedDraft: (snapshot: SubmittedDraftSnapshot) => void;
};

/** Keeps unsent drafts and failed sends in their own scope without replacing newer edits. */
export function useAgentChatComposerDraftState({
  scope,
  visibility,
}: UseAgentChatComposerDraftStateArgs): UseAgentChatComposerDraftStateResult {
  const [state, setState] = useState<ComposerDraftState>(() => createInitialDraftState(scope));
  const latestStateRef = useRef(state);
  const nextKey = scope.key;
  const nextPersistence = scope.persistence;
  const nextStartedFromKey = scope.startedFromKey;

  useLayoutEffect(() => {
    latestStateRef.current = state;
  }, [state]);

  /** Shows a state that the user did not type. A second change can come before the render of it. */
  const showState = useCallback((next: ComposerDraftState): void => {
    latestStateRef.current = next;
    setState(next);
  }, []);

  useLayoutEffect(() => {
    const current = latestStateRef.current;
    const next = { key: nextKey, persistence: nextPersistence };
    if (isSameTarget(current, next)) {
      // Update the ref alone to avoid a render loop.
      latestStateRef.current = { ...current, persistence: nextPersistence };
      return;
    }

    void current.persistence.flush();
    showState(createInitialDraftState(next));
  }, [nextKey, nextPersistence, showState]);

  useLayoutEffect(
    () =>
      nextPersistence.subscribeCleared?.(() => {
        const current = latestStateRef.current;
        if (!isSameTarget(current, { key: nextKey, persistence: nextPersistence })) return;
        showState({ ...current, draft: createEmptyComposerDraft() });
      }),
    [nextKey, nextPersistence, showState],
  );

  useEffect(() => {
    const flushDraft = (): void => {
      void latestStateRef.current.persistence.flush();
    };
    const stop = subscribeAppHide(visibility, flushDraft);
    return () => {
      stop();
      flushDraft();
    };
  }, [visibility]);

  useLayoutEffect(
    () =>
      nextPersistence.subscribeExternalChange?.(() => {
        const current = latestStateRef.current;
        if (!isSameTarget(current, { key: nextKey, persistence: nextPersistence })) return;
        showState({ ...current, draft: current.persistence.hydrate() });
      }),
    [nextKey, nextPersistence, showState],
  );

  const commitDraft = useCallback((nextDraft: AgentChatComposerDraft): void => {
    const current = latestStateRef.current;
    current.persistence.set(nextDraft);
    setState({ ...current, draft: nextDraft });
  }, []);

  const setDisplayedDraft = useCallback((nextDraft: AgentChatComposerDraft): void => {
    const current = latestStateRef.current;
    setState({ ...current, draft: nextDraft });
  }, []);

  const createSubmittedDraftSnapshot = useCallback(
    (draft: AgentChatComposerDraft): SubmittedDraftSnapshot => {
      const current = latestStateRef.current;
      return {
        key: current.key,
        persistence: current.persistence,
        version: current.persistence.readVersion(),
        submitSequence: ++submitSequence,
        draft,
      };
    },
    [],
  );

  const clearSubmittedDraft = useCallback((snapshot: SubmittedDraftSnapshot): void => {
    snapshot.persistence.clear({ onlyIfVersion: snapshot.version });
  }, []);

  const restoreSubmittedDraft = useCallback(
    (snapshot: SubmittedDraftSnapshot): void => {
      if (!draftHasMeaningfulContent(snapshot.draft)) return;
      const current = latestStateRef.current;
      const isShown = current.key === snapshot.key;
      const persistence = isShown ? current.persistence : snapshot.persistence;
      // The store has the latest text, also when another view of the chat wrote it.
      const written = persistence.hydrate();
      const draft = returnMessage(written, snapshot);
      if (draft !== written) persistence.set(draft);
      if (!isShown) {
        void persistence.flush();
        return;
      }
      showState({ ...current, draft });
    },
    [showState],
  );

  // The text of a started session stays in the editor during the change, so the caret keeps its place.
  const isStateShown = state.key === nextKey || state.key === nextStartedFromKey;
  const draftKey = JSON.stringify([state.key, state.persistence.targetKey]);
  return useMemo(
    () => ({
      draft: isStateShown ? state.draft : createEmptyComposerDraft(),
      draftKey,
      commitDraft,
      setDisplayedDraft,
      createSubmittedDraftSnapshot,
      clearSubmittedDraft,
      restoreSubmittedDraft,
    }),
    [
      clearSubmittedDraft,
      commitDraft,
      createSubmittedDraftSnapshot,
      draftKey,
      isStateShown,
      restoreSubmittedDraft,
      setDisplayedDraft,
      state.draft,
    ],
  );
}

const createInitialDraftState = ({
  key,
  persistence,
}: AgentChatDraftScope): ComposerDraftState => ({
  key,
  persistence,
  draft: persistence.hydrate(),
});
