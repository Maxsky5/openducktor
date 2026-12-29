import type { AgentModelSelection } from "@openducktor/core";
import { useCallback, useEffect, useReducer } from "react";

type DraftModelSelectionState = {
  contextKey: string | null;
  draftSelections: Partial<Record<string, AgentModelSelection | null>>;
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
  return {
    ...currentState,
    draftSelections: {
      ...currentState.draftSelections,
      [action.selectionKey]: action.selection,
    },
  };
};

export const useDraftModelSelectionState = ({
  contextKey,
  defaultSelection,
  isDefaultSelectionReady,
  selectionKey,
}: {
  contextKey: string | null;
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
  const storedDraftSelection = currentDraftState.draftSelections[selectionKey];
  const draftSelection =
    storedDraftSelection !== undefined
      ? storedDraftSelection
      : contextKey && !isDefaultSelectionReady
        ? null
        : defaultSelection;

  const applyDraftSelection = useCallback(
    (selection: AgentModelSelection | null): void => {
      dispatchDraftState({
        type: "selectionApplied",
        contextKey,
        selection,
        selectionKey,
      });
    },
    [contextKey, selectionKey],
  );

  return {
    draftSelection,
    explicitDraftSelection: storedDraftSelection ?? null,
    applyDraftSelection,
  } satisfies {
    draftSelection: AgentModelSelection | null;
    explicitDraftSelection: AgentModelSelection | null;
    applyDraftSelection: (selection: AgentModelSelection | null) => void;
  };
};
