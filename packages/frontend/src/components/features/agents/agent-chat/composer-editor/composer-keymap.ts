import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { EditorView } from "@tiptap/pm/view";
import { isApplePlatform } from "@/lib/device-platform";
import { isSteerShortcut } from "@/lib/steer-shortcut";
import type { AgentChatComposerPromptRecall } from "../agent-chat-prompt-recall";
import { dispatchUndoStep, textToSlice } from "./composer-document";
import { deleteToLineStart } from "./composer-line-delete";
import { deleteLinesBeforeComposition } from "./composer-line-replace";
import type { ComposerMenuController } from "./use-composer-menu";

/** Enter is the primary key. Command+Enter, or Control+Enter off macOS, is the alternate key. */
export type ComposerSubmitKey = "primary" | "alternate";

export type ComposerKeyActions = {
  menus: ComposerMenuController;
  /** Inserts a row of the open menu. */
  pickRow: (index: number) => void;
  onSubmit: ((key: ComposerSubmitKey) => void) | null;
  /** Puts the offered prediction in the draft, or null when the composer offers none. */
  acceptPrediction: (() => void) | null;
  promptRecall: AgentChatComposerPromptRecall | undefined;
  /** The draft that the editor shows, and the action that replaces it with a recalled one. */
  draft: AgentChatComposerDraft;
  showRecalledDraft: (draft: AgentChatComposerDraft) => void;
};

const handleMenuKey = (
  event: KeyboardEvent,
  { menus, pickRow }: Pick<ComposerKeyActions, "menus" | "pickRow">,
): boolean => {
  const { menu } = menus;
  if (!menu) return false;
  if (event.key === "ArrowDown") return menus.move(1);
  if (event.key === "ArrowUp") return menus.move(-1);
  if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
    // Only the insert of a pull request changes the typed text. Without a pull request row, Enter
    // and Tab act as if no menu were open, so that ordinary `#` text stays usable.
    if (menu.kind === "pull_request" && menu.items.length === 0) return false;
    pickRow(menu.activeIndex);
    return true;
  }
  return false;
};

/** Tab and Right Arrow accept an offered prediction. */
const handlePredictionKey = (
  event: KeyboardEvent,
  acceptPrediction: ComposerKeyActions["acceptPrediction"],
): boolean => {
  if (!acceptPrediction || (event.key !== "Tab" && event.key !== "ArrowRight")) return false;
  acceptPrediction();
  return true;
};

/** Tells if the caret is on the first or the last line on screen of the whole draft. */
const isCaretOnEdgeLine = (view: EditorView, direction: "up" | "down"): boolean => {
  const { doc, selection } = view.state;
  const edgeLine = direction === "up" ? 0 : doc.childCount - 1;
  return selection.empty && selection.$head.index(0) === edgeLine && view.endOfTextblock(direction);
};

const handleRecallKey = (
  event: KeyboardEvent,
  view: EditorView,
  { promptRecall, draft, showRecalledDraft }: ComposerKeyActions,
): boolean => {
  if (!promptRecall || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return false;
  const isUp = event.key === "ArrowUp";
  const step = promptRecall.step({
    direction: isUp ? "older" : "newer",
    draft,
    isCaretOnEdgeLine: () => isCaretOnEdgeLine(view, isUp ? "up" : "down"),
  });
  if (step.kind === "ignored") return false;
  if (step.kind === "show") showRecalledDraft(step.draft);
  return true;
};

/**
 * The keys of the composer, except Escape. Returns true when the composer took the key. ProseMirror does not call
 * this while an input method editor composes text.
 */
export const handleComposerKey = (
  view: EditorView,
  event: KeyboardEvent,
  actions: ComposerKeyActions,
): boolean => {
  const { menus, onSubmit, acceptPrediction } = actions;
  deleteLinesBeforeComposition(view, event);
  if (onSubmit && isSteerShortcut(event)) {
    if (!event.repeat) onSubmit("alternate");
    return true;
  }
  if (handleMenuKey(event, actions)) return true;

  // A prediction and prompt recall take only a key with no modifier, while no menu is open, so
  // keys such as Shift+Tab keep their normal action.
  const isPlainKey = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
  if (
    isPlainKey &&
    !menus.menu &&
    (handlePredictionKey(event, acceptPrediction) || handleRecallKey(event, view, actions))
  )
    return true;

  const { schema, selection, tr } = view.state;
  if (event.key === "Enter") {
    if (onSubmit && !event.shiftKey) onSubmit("primary");
    else dispatchUndoStep(view, tr.replaceSelection(textToSlice(schema, "\n")));
    return true;
  }
  const isBackspace = event.key === "Backspace";
  if ((isBackspace || event.key === "Delete") && !selection.empty) {
    dispatchUndoStep(view, tr.deleteSelection());
    return true;
  }
  return isBackspace && event.metaKey && isApplePlatform() && deleteToLineStart(view);
};
