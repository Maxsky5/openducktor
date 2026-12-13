import type { AgentChatSendRecovery } from "../send/agent-chat-send-result";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "../../drafts/agent-chat-composer-message-parts";
import type {
  AgentChatDraftPersistence,
  AgentChatDraftScope,
} from "../send/agent-chat-draft-scope";
import { type AppVisibility, subscribeAppHide } from "../../platform/app-visibility";

type ComposerDraftState = {
  key: string;
  persistence: AgentChatDraftPersistence | null;
  draft: AgentChatComposerDraft;
};

type UseAgentChatComposerDraftStateArgs = {
  scope: AgentChatDraftScope;
  /** The draft is written when the app hides, and also on unmount. */
  visibility: AppVisibility;
};

type SubmittedDraftSnapshot = ComposerDraftState & {
  version: number | null;
  editSequence: number;
};

type UseAgentChatComposerDraftStateResult = {
  draft: AgentChatComposerDraft;
  commitDraft: (draft: AgentChatComposerDraft) => void;
  setDisplayedDraft: (draft: AgentChatComposerDraft) => void;
  createSubmittedDraftSnapshot: (draft: AgentChatComposerDraft) => SubmittedDraftSnapshot;
  clearSubmittedDraft: (snapshot: SubmittedDraftSnapshot) => void;
  restoreSubmittedDraft: (
    snapshot: SubmittedDraftSnapshot,
    recovery?: AgentChatSendRecovery,
  ) => void;
};

/** Keeps unsent drafts and failed sends in their own scope without replacing newer edits. */
export function useAgentChatComposerDraftState({
  scope,
  visibility,
}: UseAgentChatComposerDraftStateArgs): UseAgentChatComposerDraftStateResult {
  const [state, setState] = useState<ComposerDraftState>(() => createInitialDraftState(scope));
  const latestStateRef = useRef(state);
  const pendingDraftsRef = useRef(new Map<string, AgentChatComposerDraft>());
  // Count edits across scopes so a late failure cannot restore text the user has since cleared.
  const editSequenceRef = useRef(0);
  const scopeEditsRef = useRef(new Map<string, number>());
  const nextKey = scope.key;
  const nextPersistence = scope.persistence;

  useLayoutEffect(() => {
    latestStateRef.current = state;
  }, [state]);

  useLayoutEffect(() => {
    const current = latestStateRef.current;
    const isSameDraft = current.key === nextKey;
    const isSamePersistenceTarget = current.persistence?.targetKey === nextPersistence?.targetKey;
    if (isSameDraft && isSamePersistenceTarget) {
      if (current.persistence !== nextPersistence) {
        // Callers can pass a new wrapper for the same store on each render.
        // Update the ref alone to avoid a render loop.
        latestStateRef.current = {
          key: current.key,
          persistence: nextPersistence,
          draft: current.draft,
        };
      }
      return;
    }

    if (current.persistence) {
      void current.persistence.flush();
    }

    if (isSameDraft) {
      const hasCurrentDraft = draftHasMeaningfulContent(current.draft);
      const nextDraft = hasCurrentDraft
        ? current.draft
        : (nextPersistence?.hydrate() ?? current.draft);
      if (hasCurrentDraft && nextPersistence) {
        nextPersistence.set(current.draft);
        pendingDraftsRef.current.delete(nextKey);
      }
      setState({
        key: current.key,
        persistence: nextPersistence,
        draft: nextDraft,
      });
      return;
    }

    if (current.persistence === null && draftHasMeaningfulContent(current.draft)) {
      pendingDraftsRef.current.set(current.key, current.draft);
    }

    const nextState = createInitialDraftState({ key: nextKey, persistence: nextPersistence });
    const pendingDraft = pendingDraftsRef.current.get(nextKey);
    if (pendingDraft && !draftHasMeaningfulContent(nextState.draft)) {
      nextState.draft = pendingDraft;
      nextPersistence?.set(pendingDraft);
    }
    if (nextPersistence) {
      pendingDraftsRef.current.delete(nextKey);
    }
    latestStateRef.current = nextState;
    setState(nextState);
  }, [nextKey, nextPersistence]);

  useLayoutEffect(
    () =>
      nextPersistence?.subscribeCleared?.(() => {
        const current = latestStateRef.current;
        if (current.key !== nextKey || current.persistence?.targetKey !== nextPersistence.targetKey)
          return;
        const cleared = { ...current, draft: createEmptyComposerDraft() };
        latestStateRef.current = cleared;
        setState(cleared);
      }),
    [nextKey, nextPersistence],
  );

  useEffect(() => {
    const flushDraft = (): void => {
      const persistence = latestStateRef.current.persistence;
      if (persistence) {
        void persistence.flush();
      }
    };
    const stop = subscribeAppHide(visibility, flushDraft);
    return () => {
      stop();
      flushDraft();
    };
  }, [visibility]);

  useLayoutEffect(() => {
    const subscribeExternalChange = nextPersistence?.subscribeExternalChange;
    if (!subscribeExternalChange) return;
    return subscribeExternalChange(() => {
      const current = latestStateRef.current;
      if (current.key !== nextKey || current.persistence?.targetKey !== nextPersistence.targetKey) {
        return;
      }
      editSequenceRef.current += 1;
      scopeEditsRef.current.set(current.key, editSequenceRef.current);
      pendingDraftsRef.current.delete(current.key);
      const synced: ComposerDraftState = {
        key: current.key,
        persistence: current.persistence,
        draft: current.persistence.hydrate(),
      };
      latestStateRef.current = synced;
      setState(synced);
    });
  }, [nextKey, nextPersistence]);

  const commitDraft = useCallback((nextDraft: AgentChatComposerDraft): void => {
    const current = latestStateRef.current;
    editSequenceRef.current += 1;
    scopeEditsRef.current.set(current.key, editSequenceRef.current);
    pendingDraftsRef.current.delete(current.key);
    current.persistence?.set(nextDraft);
    setState({
      key: current.key,
      persistence: current.persistence,
      draft: nextDraft,
    });
  }, []);

  const setDisplayedDraft = useCallback((nextDraft: AgentChatComposerDraft): void => {
    const current = latestStateRef.current;
    setState({
      key: current.key,
      persistence: current.persistence,
      draft: nextDraft,
    });
  }, []);

  const createSubmittedDraftSnapshot = useCallback(
    (draft: AgentChatComposerDraft): SubmittedDraftSnapshot => {
      const current = latestStateRef.current;
      return {
        key: current.key,
        persistence: current.persistence,
        version: current.persistence?.readVersion() ?? null,
        editSequence: editSequenceRef.current,
        draft,
      };
    },
    [],
  );

  const clearSubmittedDraft = useCallback((snapshot: SubmittedDraftSnapshot): void => {
    if ((scopeEditsRef.current.get(snapshot.key) ?? 0) <= snapshot.editSequence)
      pendingDraftsRef.current.delete(snapshot.key);
    if (snapshot.persistence?.clear({ onlyIfVersion: snapshot.version })) {
      snapshot.version = snapshot.persistence.readVersion();
    }
  }, []);

  const restoreSubmittedDraft = useCallback(
    (snapshot: SubmittedDraftSnapshot, recovery?: AgentChatSendRecovery): void => {
      const current = latestStateRef.current;
      if (recovery && recovery.originKey === snapshot.key) {
        if ((scopeEditsRef.current.get(recovery.recoveryKey) ?? 0) > snapshot.editSequence) return;
        if (current.key === recovery.recoveryKey && draftHasMeaningfulContent(current.draft)) {
          return;
        }
        if (
          recovery.recoveryKey === snapshot.key &&
          snapshot.persistence &&
          snapshot.persistence.readVersion() !== snapshot.version
        ) {
          return;
        }
        pendingDraftsRef.current.set(recovery.recoveryKey, snapshot.draft);
        if (current.key === recovery.recoveryKey) {
          if (current.persistence) {
            current.persistence.set(snapshot.draft);
            pendingDraftsRef.current.delete(current.key);
          }
          const restored = { ...current, draft: snapshot.draft };
          latestStateRef.current = restored;
          setState(restored);
        }
        return;
      }
      if ((scopeEditsRef.current.get(snapshot.key) ?? 0) > snapshot.editSequence) return;
      if (current.key === snapshot.key && draftHasMeaningfulContent(current.draft)) return;
      if (snapshot.persistence) {
        if (snapshot.persistence.readVersion() !== snapshot.version) return;
        snapshot.persistence.set(snapshot.draft);
        if (current.key !== snapshot.key) void snapshot.persistence.flush();
      } else if (current.key !== snapshot.key) {
        pendingDraftsRef.current.set(snapshot.key, snapshot.draft);
      } else {
        current.persistence?.set(snapshot.draft);
      }
      if (current.key !== snapshot.key) return;

      setState({
        key: current.key,
        persistence: current.persistence,
        draft: snapshot.draft,
      });
    },
    [],
  );

  return useMemo(
    () => ({
      draft: state.key === nextKey ? state.draft : createEmptyComposerDraft(),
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
      restoreSubmittedDraft,
      nextKey,
      setDisplayedDraft,
      state.draft,
      state.key,
    ],
  );
}

const createInitialDraftState = ({
  key,
  persistence,
}: AgentChatDraftScope): ComposerDraftState => ({
  key,
  persistence,
  draft: persistence?.hydrate() ?? createEmptyComposerDraft(),
});
