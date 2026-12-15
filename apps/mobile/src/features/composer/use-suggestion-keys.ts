import type {
  AgentChatComposerDraft,
  AgentChatComposerDraftEdit,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { useCallback, useMemo, useState } from "react";
import type {
  HardwareEnterEvent,
  HardwareNavigationEvent,
} from "../../../modules/openducktor-keyboard";
import {
  type ComposerSuggestion,
  type ComposerTrigger,
  insertSuggestionEdit,
  readComposerTrigger,
} from "./composer-segments";
import { resolveSuggestionKey, suggestionNavigationKeys } from "./hardware-enter";
import type { useComposerDraftEditor } from "./use-composer-draft-editor";
import type { ComposerSuggestions } from "./use-composer-suggestions";

/** The trigger text that the user closed with Escape. It stays closed while the caret stays in it. */
type DismissedTrigger = { textSegmentId: string; rangeStart: number };

const isDismissed = (trigger: ComposerTrigger | null, dismissed: DismissedTrigger | null) =>
  trigger !== null &&
  dismissed !== null &&
  trigger.textSegmentId === dismissed.textSegmentId &&
  trigger.rangeStart === dismissed.rangeStart;

/**
 * The trigger at the caret, or null after Escape until the caret leaves that trigger text. A new
 * trigger opens its list again.
 */
export function useDismissibleTrigger(trigger: ComposerTrigger | null) {
  const [dismissed, setDismissed] = useState<DismissedTrigger | null>(null);
  const closed = isDismissed(trigger, dismissed);
  if (dismissed !== null && !closed) setDismissed(null);
  const dismiss = useCallback(() => {
    if (trigger)
      setDismissed({ textSegmentId: trigger.textSegmentId, rangeStart: trigger.rangeStart });
  }, [trigger]);
  return { trigger: closed ? null : trigger, dismiss };
}

/** Catalogs can rebuild or reorder the rows while the user chooses a target. */
function useSuggestionHighlight(items: readonly ComposerSuggestion[]) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const index = activeId === null ? 0 : items.findIndex((item) => item.id === activeId);
  if (index < 0) setActiveId(null);
  const activeIndex = Math.max(0, index);
  const move = useCallback(
    (direction: 1 | -1) => {
      if (items.length === 0) return;
      const next = (activeIndex + direction + items.length) % items.length;
      setActiveId(items[next]!.id);
    },
    [activeIndex, items],
  );
  return { activeIndex, move };
}

/** The hardware keys of a suggestion list: the highlight, Tab, and Escape. */
export function useSuggestionKeys({
  items,
  pick,
  dismiss,
}: {
  items: readonly ComposerSuggestion[];
  pick: (suggestion: ComposerSuggestion) => void;
  dismiss: () => void;
}) {
  const { activeIndex, move } = useSuggestionHighlight(items);
  const pickActive = useCallback(() => {
    const item = items[activeIndex];
    if (item) pick(item);
  }, [activeIndex, items, pick]);
  const onHardwareNavigation = useCallback(
    ({ nativeEvent }: HardwareNavigationEvent) => {
      const action = resolveSuggestionKey(nativeEvent.key, items.length);
      if (action.kind === "move") move(action.direction);
      if (action.kind === "pick") pickActive();
      if (action.kind === "dismiss") dismiss();
    },
    [dismiss, items.length, move, pickActive],
  );
  return { activeIndex, pickActive, onHardwareNavigation };
}

type TriggerSupport = Parameters<typeof readComposerTrigger>[3];

/**
 * The focus of a composer field and the trigger at its caret. The trigger shows only while the
 * field has the focus and takes input.
 */
export function useCaretTrigger({
  draft,
  editor,
  disabled,
  support,
}: {
  draft: AgentChatComposerDraft;
  editor: Pick<ReturnType<typeof useComposerDraftEditor>, "noteFocus" | "caret">;
  disabled: boolean;
  support: TriggerSupport;
}) {
  const [focused, setFocused] = useState(false);
  const { noteFocus, caret } = editor;
  const onFocusChange = useCallback(
    (next: boolean) => {
      setFocused(next);
      noteFocus(next);
    },
    [noteFocus],
  );
  const caretTrigger = useMemo(
    () =>
      focused && caret && !disabled
        ? readComposerTrigger(draft, caret.segmentId, caret.offset, support)
        : null,
    [caret, disabled, draft, focused, support],
  );
  const { trigger, dismiss } = useDismissibleTrigger(caretTrigger);
  return { focused, onFocusChange, trigger, dismiss };
}

/** Picking a suggestion of the trigger with a tap or the hardware keys. */
export function useSuggestionPicking({
  trigger,
  suggestions,
  dismiss,
  applyStructuralEdit,
}: {
  trigger: ComposerTrigger | null;
  suggestions: ComposerSuggestions;
  dismiss: () => void;
  applyStructuralEdit: (edit: AgentChatComposerDraftEdit) => void;
}) {
  const pickSuggestion = useCallback(
    (suggestion: ComposerSuggestion) => {
      if (trigger) applyStructuralEdit(insertSuggestionEdit(trigger, suggestion));
    },
    [applyStructuralEdit, trigger],
  );
  const { activeIndex, pickActive, onHardwareNavigation } = useSuggestionKeys({
    items: suggestions.items,
    pick: pickSuggestion,
    dismiss,
  });
  return {
    pickSuggestion,
    /** The highlighted row, which hardware Enter and Tab insert. */
    activeSuggestionIndex: activeIndex,
    pickActive,
    navigationKeys: suggestionNavigationKeys(trigger !== null, suggestions),
    onHardwareNavigation,
  };
}

/** Enter in a form picks a suggestion or adds a line. Only the form button submits the edit. */
export function useFormSuggestions(
  editor: ReturnType<typeof useComposerDraftEditor>,
  trigger: ComposerTrigger | null,
  suggestions: ComposerSuggestions,
  dismiss: () => void,
) {
  const { caret, applyStructuralEdit } = editor;
  const picking = useSuggestionPicking({ trigger, suggestions, dismiss, applyStructuralEdit });
  const { pickActive } = picking;
  const onHardwareEnter = useCallback(
    ({ nativeEvent }: HardwareEnterEvent) => {
      if (nativeEvent.shift) return;
      if (suggestions.items.length) return pickActive();
      if (caret) {
        applyStructuralEdit({
          type: "insert_newline",
          segmentId: caret.segmentId,
          caretOffset: caret.offset,
        });
      }
    },
    [applyStructuralEdit, caret, pickActive, suggestions.items.length],
  );
  return { ...picking, onHardwareEnter };
}
