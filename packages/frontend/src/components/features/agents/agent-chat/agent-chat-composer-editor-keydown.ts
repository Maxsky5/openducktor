import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import { isSteerShortcut } from "@/lib/steer-shortcut";
import { isApplePlatform } from "@/lib/device-platform";
import type { AgentSkillReference, AgentSlashCommand } from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  applyComposerDraftEdit,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { closeComposerAutocompleteMenus } from "./agent-chat-composer-menu-state";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import { isComposerCaretOnEdgeLine } from "./agent-chat-composer-caret-line";
import type { PullRequestSearchItem } from "@openducktor/contracts";
import type {
  PullRequestMenuState,
  ReferenceMenuState,
  SkillMenuState,
  SlashMenuState,
} from "./use-agent-chat-composer-editor-autocomplete";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import {
  type ActiveTextSelection,
  type ActiveTextSelectionRange,
  getLastTextSelectionTarget,
  type TextSelectionTarget,
  type UseAgentChatComposerEditorSelectionResult,
} from "./use-agent-chat-composer-editor-selection";

type KeyDownSelection = Pick<
  UseAgentChatComposerEditorSelectionResult,
  | "resolveActiveTextSelection"
  | "resolveActiveTextSelectionRange"
  | "resolveSelectionTargetForLineBreak"
  | "focusTextSegmentWithMemory"
>;

type ComposerKeyboardEvent = {
  altKey: boolean;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
  repeat: boolean;
  shiftKey: boolean;
  target?: EventTarget | null;
  nativeEvent: { isComposing: boolean };
  preventDefault(): void;
};

/** The keyboard view of the `#` pull request picker. */
export type PullRequestMenuKeyboard = {
  state: PullRequestMenuState | null;
  items: PullRequestSearchItem[];
  activeIndex: number;
  moveActiveIndex: (direction: 1 | -1) => boolean;
  select: (item: PullRequestSearchItem) => void;
  dismiss: () => void;
};

/** The keys of a prediction that the empty composer offers. */
export type ComposerPredictionKeyboard = {
  /** Puts the prediction in the draft. It does nothing when the draft is not empty. */
  accept: () => void;
  /** Hides the prediction until a newer turn completes. */
  dismiss: () => void;
};

type HandleComposerEditorKeyDownArgs = {
  event: ComposerKeyboardEvent;
  root: HTMLDivElement;
  sourceDraft: AgentChatComposerDraft;
  activeSelection: ActiveTextSelection | null;
  disabled: boolean;
  selection: KeyDownSelection;
  selectComposerContents: (root: HTMLDivElement) => boolean;
  isComposerContentFullySelected: (root: HTMLDivElement) => boolean;
  referenceMenuState: ReferenceMenuState | null;
  slashMenuState: SlashMenuState | null;
  skillMenuState: SkillMenuState | null;
  pullRequestMenu: PullRequestMenuKeyboard;
  filteredSlashCommands: AgentSlashCommand[];
  filteredSkills: AgentSkillReference[];
  referenceMenuItems: ReferenceMenuItem[];
  activeSlashIndex: number;
  activeSkillIndex: number;
  activeReferenceIndex: number;
  moveActiveReferenceIndex: (direction: 1 | -1) => boolean;
  moveActiveSlashIndex: (direction: 1 | -1) => boolean;
  moveActiveSkillIndex: (direction: 1 | -1) => boolean;
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
  primaryMode?: AgentMessageSubmitMode;
  onSend: ((mode: AgentMessageSubmitMode) => void) | null;
  clearComposerContents: () => boolean;
  insertNewlineAtSelectionTarget: (selectionTarget: TextSelectionTarget | null) => boolean;
  selectSlashCommand: (command: AgentSlashCommand) => void;
  selectSkillReference: (skill: AgentSkillReference) => void;
  selectReference: (item: ReferenceMenuItem) => void;
  applyEditResult: (result: ReturnType<typeof applyComposerDraftEdit>) => boolean;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
  /** The offered prediction, or null when the composer offers none. */
  prediction?: ComposerPredictionKeyboard | null | undefined;
};

/** On Apple platforms, Control+A is the system key for the start of the paragraph. */
const isSelectAllShortcut = (event: ComposerKeyboardEvent): boolean => {
  return (
    (event.metaKey || (event.ctrlKey && !isApplePlatform())) && event.key.toLowerCase() === "a"
  );
};

/**
 * Only the insert of a pull request changes the typed text. Without a pull request row, Enter and
 * Tab act as if no picker were open, so that ordinary `#` text stays usable.
 */
const handlePullRequestMenuKeyDown = (
  event: ComposerKeyboardEvent,
  pullRequestMenu: PullRequestMenuKeyboard,
): boolean => {
  if (!pullRequestMenu.state) {
    return false;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    pullRequestMenu.dismiss();
    return true;
  }

  if (pullRequestMenu.items.length === 0) {
    return false;
  }

  if (event.key === "ArrowDown" && pullRequestMenu.moveActiveIndex(1)) {
    event.preventDefault();
    return true;
  }

  if (event.key === "ArrowUp" && pullRequestMenu.moveActiveIndex(-1)) {
    event.preventDefault();
    return true;
  }

  if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
    const item = pullRequestMenu.items[pullRequestMenu.activeIndex] ?? pullRequestMenu.items[0];
    if (item) {
      event.preventDefault();
      pullRequestMenu.select(item);
      return true;
    }
  }

  return false;
};

const handleReferenceMenuKeyDown = ({
  event,
  referenceMenuState,
  activeReferenceIndex,
  moveActiveReferenceIndex,
  referenceMenuItems,
  selectReference,
}: {
  event: ComposerKeyboardEvent;
  referenceMenuState: ReferenceMenuState | null;
  activeReferenceIndex: number;
  moveActiveReferenceIndex: (direction: 1 | -1) => boolean;
  referenceMenuItems: ReferenceMenuItem[];
  selectReference: (item: ReferenceMenuItem) => void;
}): boolean => {
  if (!referenceMenuState) {
    return false;
  }

  if (event.key === "ArrowDown" && moveActiveReferenceIndex(1)) {
    event.preventDefault();
    return true;
  }

  if (event.key === "ArrowUp" && moveActiveReferenceIndex(-1)) {
    event.preventDefault();
    return true;
  }

  if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
    const item = referenceMenuItems[activeReferenceIndex] ?? referenceMenuItems[0];
    if (!item) {
      event.preventDefault();
      return true;
    }

    event.preventDefault();
    selectReference(item);
    return true;
  }

  return false;
};

const handleSlashMenuKeyDown = ({
  event,
  slashMenuState,
  filteredSlashCommands,
  activeSlashIndex,
  moveActiveSlashIndex,
  selectSlashCommand,
}: {
  event: ComposerKeyboardEvent;
  slashMenuState: SlashMenuState | null;
  filteredSlashCommands: AgentSlashCommand[];
  activeSlashIndex: number;
  moveActiveSlashIndex: (direction: 1 | -1) => boolean;
  selectSlashCommand: (command: AgentSlashCommand) => void;
}): boolean => {
  if (!slashMenuState) {
    return false;
  }

  if (event.key === "ArrowDown" && moveActiveSlashIndex(1)) {
    event.preventDefault();
    return true;
  }

  if (event.key === "ArrowUp" && moveActiveSlashIndex(-1)) {
    event.preventDefault();
    return true;
  }

  if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
    event.preventDefault();
    const command = filteredSlashCommands[activeSlashIndex] ?? filteredSlashCommands[0];
    if (command) {
      selectSlashCommand(command);
    }
    return true;
  }

  return false;
};

const handleSkillMenuKeyDown = ({
  event,
  skillMenuState,
  filteredSkills,
  activeSkillIndex,
  moveActiveSkillIndex,
  selectSkillReference,
}: {
  event: ComposerKeyboardEvent;
  skillMenuState: SkillMenuState | null;
  filteredSkills: AgentSkillReference[];
  activeSkillIndex: number;
  moveActiveSkillIndex: (direction: 1 | -1) => boolean;
  selectSkillReference: (skill: AgentSkillReference) => void;
}): boolean => {
  if (!skillMenuState) {
    return false;
  }

  if (event.key === "ArrowDown" && moveActiveSkillIndex(1)) {
    event.preventDefault();
    return true;
  }

  if (event.key === "ArrowUp" && moveActiveSkillIndex(-1)) {
    event.preventDefault();
    return true;
  }

  if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
    event.preventDefault();
    const skill = filteredSkills[activeSkillIndex] ?? filteredSkills[0];
    if (skill) {
      selectSkillReference(skill);
    }
    return true;
  }

  return false;
};

const removeChipEditType = (
  kind:
    | "slash_command"
    | "file_reference"
    | "skill_mention"
    | "subagent_reference"
    | "terminal_excerpt"
    | "model_mention"
    | "pull_request_reference"
    | "session_mention",
):
  | "remove_slash_command"
  | "remove_file_reference"
  | "remove_skill_reference"
  | "remove_subagent_reference"
  | "remove_terminal_excerpt"
  | "remove_model_mention"
  | "remove_pull_request_reference"
  | "remove_session_mention" => {
  switch (kind) {
    case "model_mention":
      return "remove_model_mention";
    case "pull_request_reference":
      return "remove_pull_request_reference";
    case "slash_command":
      return "remove_slash_command";
    case "file_reference":
      return "remove_file_reference";
    case "skill_mention":
      return "remove_skill_reference";
    case "subagent_reference":
      return "remove_subagent_reference";
    case "terminal_excerpt":
      return "remove_terminal_excerpt";
    case "session_mention":
      return "remove_session_mention";
  }
};

const removeAdjacentChip = ({
  event,
  sourceDraft,
  repairedSelection,
  applyEditResult,
  closeSlashMenu,
  closeReferenceMenu,
  closeSkillMenu,
  closePullRequestMenu,
}: {
  event: ComposerKeyboardEvent;
  sourceDraft: AgentChatComposerDraft;
  repairedSelection: ActiveTextSelection;
  applyEditResult: (result: ReturnType<typeof applyComposerDraftEdit>) => boolean;
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
}): boolean => {
  if (event.key !== "Backspace" || repairedSelection.caretOffset !== 0) {
    return false;
  }

  const currentIndex = sourceDraft.segments.findIndex(
    (segment) => segment.id === repairedSelection.segmentId,
  );
  const previousSegment = currentIndex > 0 ? sourceDraft.segments[currentIndex - 1] : null;
  if (!previousSegment || previousSegment.kind === "text") {
    return false;
  }

  event.preventDefault();
  const didApply = applyEditResult(
    applyComposerDraftEdit(sourceDraft, {
      type: removeChipEditType(previousSegment.kind),
      segmentId: previousSegment.id,
    }),
  );
  if (didApply) {
    closeComposerAutocompleteMenus({
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    });
  }
  return true;
};

const removeTrailingLineBreak = ({
  event,
  sourceDraft,
  repairedSelection,
  applyEditResult,
  closeSlashMenu,
  closeReferenceMenu,
  closeSkillMenu,
  closePullRequestMenu,
}: {
  event: ComposerKeyboardEvent;
  sourceDraft: AgentChatComposerDraft;
  repairedSelection: ActiveTextSelection;
  applyEditResult: (result: ReturnType<typeof applyComposerDraftEdit>) => boolean;
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
}): boolean => {
  if (
    event.key !== "Backspace" ||
    event.metaKey ||
    repairedSelection.caretOffset !== repairedSelection.text.length ||
    !repairedSelection.text.endsWith("\n")
  ) {
    return false;
  }

  event.preventDefault();
  const nextText = repairedSelection.text.slice(0, -1);
  const didApply = applyEditResult(
    applyComposerDraftEdit(sourceDraft, {
      type: "update_text",
      segmentId: repairedSelection.segmentId,
      text: nextText,
      caretOffset: nextText.length,
    }),
  );
  if (didApply) {
    closeComposerAutocompleteMenus({
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    });
  }
  return true;
};

const resolveCurrentLineStart = (
  sourceDraft: AgentChatComposerDraft,
  repairedSelection: ActiveTextSelection,
  boundedCaretOffset: number,
): TextSelectionTarget | null => {
  const currentIndex = sourceDraft.segments.findIndex(
    (segment) => segment.id === repairedSelection.segmentId,
  );
  const currentSegment = sourceDraft.segments[currentIndex];
  if (currentSegment?.kind !== "text") {
    return null;
  }

  const segmentLineStart = currentSegment.text.lastIndexOf("\n", boundedCaretOffset - 1) + 1;
  if (segmentLineStart > 0) {
    return {
      segmentId: currentSegment.id,
      offset: segmentLineStart,
    };
  }

  let lineStart: TextSelectionTarget = {
    segmentId: currentSegment.id,
    offset: 0,
  };
  for (let index = currentIndex - 1; index >= 0; index -= 1) {
    const segment = sourceDraft.segments[index];
    if (segment?.kind !== "text") {
      continue;
    }

    const previousLineBreakOffset = segment.text.lastIndexOf("\n");
    lineStart = {
      segmentId: segment.id,
      offset: previousLineBreakOffset + 1,
    };
    if (previousLineBreakOffset >= 0) {
      return lineStart;
    }
  }

  return lineStart;
};

const removeCurrentLineText = ({
  event,
  sourceDraft,
  repairedSelection,
  applyEditResult,
  closeSlashMenu,
  closeReferenceMenu,
  closeSkillMenu,
  closePullRequestMenu,
}: {
  event: ComposerKeyboardEvent;
  sourceDraft: AgentChatComposerDraft;
  repairedSelection: ActiveTextSelection;
  applyEditResult: (result: ReturnType<typeof applyComposerDraftEdit>) => boolean;
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
}): boolean => {
  if (event.key !== "Backspace" || !event.metaKey || repairedSelection.caretOffset === null) {
    return false;
  }

  const boundedCaretOffset = Math.max(
    0,
    Math.min(repairedSelection.caretOffset, repairedSelection.text.length),
  );
  const lineStart = resolveCurrentLineStart(sourceDraft, repairedSelection, boundedCaretOffset);
  if (
    !lineStart ||
    (lineStart.segmentId === repairedSelection.segmentId && lineStart.offset >= boundedCaretOffset)
  ) {
    return false;
  }

  event.preventDefault();
  const didApply = applyEditResult(
    applyComposerDraftEdit(sourceDraft, {
      type: "remove_segment_range",
      startTextSegmentId: lineStart.segmentId,
      startOffset: lineStart.offset,
      endTextSegmentId: repairedSelection.segmentId,
      endOffset: boundedCaretOffset,
    }),
  );
  if (didApply) {
    closeComposerAutocompleteMenus({
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    });
  }
  return true;
};

const removeSelectedTextRange = ({
  event,
  sourceDraft,
  selectedRange,
  applyEditResult,
  closeSlashMenu,
  closeReferenceMenu,
  closeSkillMenu,
  closePullRequestMenu,
}: {
  event: ComposerKeyboardEvent;
  sourceDraft: AgentChatComposerDraft;
  selectedRange: ActiveTextSelectionRange | null;
  applyEditResult: (result: ReturnType<typeof applyComposerDraftEdit>) => boolean;
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
}): boolean => {
  if (
    !selectedRange ||
    (event.key !== "Backspace" && event.key !== "Delete") ||
    (selectedRange.start.segmentId === selectedRange.end.segmentId &&
      selectedRange.start.offset >= selectedRange.end.offset)
  ) {
    return false;
  }

  event.preventDefault();
  const didApply = applyEditResult(
    applyComposerDraftEdit(sourceDraft, {
      type: "remove_segment_range",
      startTextSegmentId: selectedRange.start.segmentId,
      startOffset: selectedRange.start.offset,
      endTextSegmentId: selectedRange.end.segmentId,
      endOffset: selectedRange.end.offset,
    }),
  );
  if (didApply) {
    closeComposerAutocompleteMenus({
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    });
  }
  return true;
};

/** Tab and Right Arrow accept an offered prediction, and Escape dismisses it. */
const handlePredictionKeyDown = (
  event: ComposerKeyboardEvent,
  prediction: ComposerPredictionKeyboard | null | undefined,
): boolean => {
  if (!prediction) return false;
  if (event.key === "Tab" || event.key === "ArrowRight") {
    event.preventDefault();
    prediction.accept();
    return true;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    prediction.dismiss();
    return true;
  }
  return false;
};

const handlePromptRecallKeyDown = ({
  event,
  root,
  sourceDraft,
  promptRecall,
  applyEditResult,
}: {
  event: ComposerKeyboardEvent;
  root: HTMLDivElement;
  sourceDraft: AgentChatComposerDraft;
  promptRecall: AgentChatComposerPromptRecall | undefined;
  applyEditResult: (result: ReturnType<typeof applyComposerDraftEdit>) => boolean;
}): boolean => {
  if (!promptRecall || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) {
    return false;
  }

  const direction = event.key === "ArrowUp" ? "older" : "newer";
  const edge = direction === "older" ? "first" : "last";
  const step = promptRecall.step({
    direction,
    draft: sourceDraft,
    isCaretOnEdgeLine: () => isComposerCaretOnEdgeLine(root, edge),
  });
  if (step.kind === "ignored") {
    return false;
  }
  if (step.kind === "stay") {
    event.preventDefault();
    return true;
  }

  event.preventDefault();
  applyEditResult({
    draft: step.draft,
    focusTarget: getLastTextSelectionTarget(step.draft),
  });
  return true;
};

export const handleComposerEditorKeyDown = ({
  event,
  root,
  sourceDraft,
  activeSelection,
  disabled,
  selection,
  selectComposerContents,
  isComposerContentFullySelected,
  referenceMenuState,
  slashMenuState,
  skillMenuState,
  pullRequestMenu,
  filteredSlashCommands,
  filteredSkills,
  referenceMenuItems,
  activeSlashIndex,
  activeSkillIndex,
  activeReferenceIndex,
  moveActiveReferenceIndex,
  moveActiveSlashIndex,
  moveActiveSkillIndex,
  closeSlashMenu,
  closeReferenceMenu,
  closeSkillMenu,
  closePullRequestMenu,
  primaryMode = "default",
  onSend,
  clearComposerContents,
  insertNewlineAtSelectionTarget,
  selectSlashCommand,
  selectSkillReference,
  selectReference,
  applyEditResult,
  promptRecall,
  prediction,
}: HandleComposerEditorKeyDownArgs): boolean => {
  // An input method editor owns keys while it composes text, including Enter.
  if (event.nativeEvent.isComposing) {
    return false;
  }

  // Interactive controls inside non-editable chips (such as a remove button) own their own keys.
  if (
    event.target instanceof Element &&
    event.target.closest('button,a,[role="button"]') !== null
  ) {
    return false;
  }

  if (onSend && isSteerShortcut(event)) {
    event.preventDefault();
    if (!disabled && !event.repeat) {
      onSend(primaryMode === "default" ? "steer" : "default");
    }
    return true;
  }

  if (isSelectAllShortcut(event)) {
    if (selectComposerContents(root)) {
      event.preventDefault();
    }
    return true;
  }

  if (
    (event.key === "Backspace" || event.key === "Delete") &&
    isComposerContentFullySelected(root)
  ) {
    event.preventDefault();
    void clearComposerContents();
    return true;
  }

  if (handlePullRequestMenuKeyDown(event, pullRequestMenu)) {
    return true;
  }

  if (
    handleReferenceMenuKeyDown({
      event,
      referenceMenuState,
      activeReferenceIndex,
      moveActiveReferenceIndex,
      referenceMenuItems,
      selectReference,
    })
  ) {
    return true;
  }

  if (
    handleSlashMenuKeyDown({
      event,
      slashMenuState,
      filteredSlashCommands,
      activeSlashIndex,
      moveActiveSlashIndex,
      selectSlashCommand,
    })
  ) {
    return true;
  }

  if (
    handleSkillMenuKeyDown({
      event,
      skillMenuState,
      filteredSkills,
      activeSkillIndex,
      moveActiveSkillIndex,
      selectSkillReference,
    })
  ) {
    return true;
  }

  if (event.key === "Escape" && referenceMenuState) {
    event.preventDefault();
    closeReferenceMenu();
    return true;
  }

  if (event.key === "Escape" && slashMenuState) {
    event.preventDefault();
    closeSlashMenu();
    return true;
  }

  if (event.key === "Escape" && skillMenuState) {
    event.preventDefault();
    closeSkillMenu();
    return true;
  }

  // A prediction and prompt recall take only a key with no modifier, while no menu is open, so
  // keys such as Shift+Tab keep their normal action.
  const takesPlainKey =
    !disabled &&
    referenceMenuState === null &&
    slashMenuState === null &&
    skillMenuState === null &&
    pullRequestMenu.state === null &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey;
  if (
    takesPlainKey &&
    (handlePredictionKeyDown(event, prediction) ||
      handlePromptRecallKeyDown({ event, root, sourceDraft, promptRecall, applyEditResult }))
  ) {
    return true;
  }

  if (event.key === "Enter" && !event.shiftKey && onSend) {
    event.preventDefault();
    if (!disabled) {
      onSend(primaryMode);
    }
    return true;
  }

  if (event.key === "Enter") {
    event.preventDefault();
    void insertNewlineAtSelectionTarget(
      selection.resolveSelectionTargetForLineBreak(root, sourceDraft, activeSelection),
    );
    return true;
  }

  if (
    removeSelectedTextRange({
      event,
      sourceDraft,
      selectedRange: selection.resolveActiveTextSelectionRange(root, sourceDraft),
      applyEditResult,
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    })
  ) {
    return true;
  }

  const repairedSelection =
    activeSelection ?? selection.resolveActiveTextSelection(root, sourceDraft);
  if (!repairedSelection) {
    return false;
  }

  if (
    event.key === "Backspace" &&
    repairedSelection.text.length === 0 &&
    !draftHasMeaningfulContent(sourceDraft)
  ) {
    event.preventDefault();
    selection.focusTextSegmentWithMemory(repairedSelection.segmentId, 0, sourceDraft);
    return true;
  }

  if (
    removeCurrentLineText({
      event,
      sourceDraft,
      repairedSelection,
      applyEditResult,
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    })
  ) {
    return true;
  }

  if (
    removeTrailingLineBreak({
      event,
      sourceDraft,
      repairedSelection,
      applyEditResult,
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    })
  ) {
    return true;
  }

  return removeAdjacentChip({
    event,
    sourceDraft,
    repairedSelection,
    applyEditResult,
    closeSlashMenu,
    closeReferenceMenu,
    closeSkillMenu,
    closePullRequestMenu,
  });
};
