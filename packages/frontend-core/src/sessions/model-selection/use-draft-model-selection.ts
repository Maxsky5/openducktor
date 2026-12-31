import type { AgentModelSelection } from "@openducktor/core";
import { useCallback, useEffect, useReducer } from "react";

type StoredDraftSelection = {
  selection: AgentModelSelection;
  runnerId: string | null;
};

type DraftModelSelectionState = {
  contextKey: string | null;
  draftSelections: Partial<Record<string, StoredDraftSelection>>;
};

type DraftModelSelectionAction =
  | {
      type: "contextChanged";
      contextKey: string | null;
    }
  | {
      type: "selectionApplied";
      contextKey: string | null;
      selection: AgentModelSelection | null;
      runnerId: string | null;
      selectionKey: string;
    };

const createDraftModelSelectionState = ({
  contextKey,
}: {
  contextKey: string | null;
}): DraftModelSelectionState => ({
  contextKey,
  draftSelections: {},
});

const draftStateForContext = (
  state: DraftModelSelectionState,
  contextKey: string | null,
): DraftModelSelectionState => {
  if (state.contextKey !== contextKey) {
    return createDraftModelSelectionState({ contextKey });
  }
  return state;
};

const draftModelSelectionReducer = (
  state: DraftModelSelectionState,
  action: DraftModelSelectionAction,
): DraftModelSelectionState => {
  if (action.type === "contextChanged") {
    return draftStateForContext(state, action.contextKey);
  }
  const currentState = draftStateForContext(state, action.contextKey);
  if (action.selection === null) {
    if (!(action.selectionKey in currentState.draftSelections)) return currentState;
    const { [action.selectionKey]: _removed, ...rest } = currentState.draftSelections;
    return { ...currentState, draftSelections: rest };
  }
  return {
    ...currentState,
    draftSelections: {
      ...currentState.draftSelections,
      [action.selectionKey]: { selection: action.selection, runnerId: action.runnerId },
    },
  };
};

export const useDraftModelSelectionState = ({
  contextKey,
  runnerId = null,
  defaultSelection,
  isDefaultSelectionReady,
  selectionKey,
}: {
  contextKey: string | null;
  runnerId?: string | null | undefined;
  defaultSelection: AgentModelSelection | null;
  isDefaultSelectionReady: boolean;
  selectionKey: string;
}) => {
  const [draftState, dispatchDraftState] = useReducer(
    draftModelSelectionReducer,
    { contextKey },
    createDraftModelSelectionState,
  );
  useEffect(() => {
    dispatchDraftState({ type: "contextChanged", contextKey });
  }, [contextKey]);
  const currentDraftState = draftStateForContext(draftState, contextKey);
  const storedDraftEntry = currentDraftState.draftSelections[selectionKey];
  const draftSelection =
    storedDraftEntry !== undefined
      ? storedDraftEntry.selection
      : contextKey && !isDefaultSelectionReady
        ? null
        : defaultSelection;

  const applyDraftSelection = useCallback(
    (selection: AgentModelSelection | null): void => {
      dispatchDraftState({
        type: "selectionApplied",
        contextKey,
        selection,
        runnerId: runnerId ?? null,
        selectionKey,
      });
    },
    [contextKey, runnerId, selectionKey],
  );

  return {
    draftSelection,
    explicitDraftSelection: storedDraftEntry?.selection ?? null,
    explicitDraftRunnerId: storedDraftEntry?.runnerId ?? null,
    applyDraftSelection,
  } satisfies {
    draftSelection: AgentModelSelection | null;
    explicitDraftSelection: AgentModelSelection | null;
    explicitDraftRunnerId: string | null;
    applyDraftSelection: (selection: AgentModelSelection | null) => void;
  };
};
