import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import {
  convertPastedSessionLinks,
  SESSION_LINK_CHECK_FAILED_TITLE,
  sessionLinkCheckFailedDescription,
} from "@openducktor/frontend-core/drafts/session-link-paste";
import { toast } from "sonner";
import type { AgentSkillReference, AgentSlashCommand } from "@openducktor/core";
import type { MutableRefObject, KeyboardEvent as ReactKeyboardEvent } from "react";
import { classifyAttachment } from "@openducktor/frontend-core/drafts/agent-chat-attachments";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  type applyComposerDraftEdit,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  type ComposerPredictionKeyboard,
  handleComposerEditorKeyDown,
  type PullRequestMenuKeyboard,
} from "./agent-chat-composer-editor-keydown";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import { replaceComposerSelectionWithText } from "./agent-chat-composer-selection";
import {
  AUTOCOMPLETE_NAVIGATION_KEYS,
  type ReferenceMenuState,
  type TextMenuState,
} from "./use-agent-chat-composer-editor-autocomplete";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import {
  deriveTextSelectionTargetAfterInput,
  parseComposerDraftFromRoot,
  readActiveTextSelection,
  resolveSelectionTargetFromActiveSelection,
  resolveTextSelectionTarget,
  type TextSelectionTarget,
  type UseAgentChatComposerEditorSelectionResult,
} from "./use-agent-chat-composer-editor-selection";

type ApplyEditResult = (result: ReturnType<typeof applyComposerDraftEdit>) => boolean;

type ComposerEditorEvent = {
  currentTarget: HTMLDivElement;
  target: EventTarget;
};

type ComposerPasteEvent = ComposerEditorEvent & {
  clipboardData: DataTransfer;
  preventDefault(): void;
};

const isPastedImageFile = (file: File, mime?: string): boolean => {
  return classifyAttachment({ name: file.name, mime: mime || file.type }) === "image";
};

const readPastedImageFiles = (clipboardData: DataTransfer): File[] => {
  const itemFiles = Array.from(clipboardData.items).flatMap((item) => {
    const file = item.getAsFile();
    return file && isPastedImageFile(file, item.type) ? [file] : [];
  });
  return itemFiles.length > 0
    ? itemFiles
    : Array.from(clipboardData.files).filter((file) => isPastedImageFile(file));
};

const selectComposerContents = (root: HTMLElement): boolean => {
  const selection = root.ownerDocument.getSelection();
  if (!selection) {
    return false;
  }

  const range = root.ownerDocument.createRange();
  range.selectNodeContents(root);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
};

const isComposerContentFullySelected = (root: HTMLElement): boolean => {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return false;
  }

  const selectionRange = selection.getRangeAt(0);
  const fullRange = root.ownerDocument.createRange();
  fullRange.selectNodeContents(root);

  return (
    selectionRange.compareBoundaryPoints(Range.START_TO_START, fullRange) === 0 &&
    selectionRange.compareBoundaryPoints(Range.END_TO_END, fullRange) === 0
  );
};

type UseAgentChatComposerEditorEventsArgs = {
  disabled: boolean;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  onEditorInput: () => void;
  onAddFiles: (files: File[]) => void;
  primaryMode?: AgentMessageSubmitMode;
  onSend: ((mode: AgentMessageSubmitMode) => void) | null;
  latestDraftRef: MutableRefObject<AgentChatComposerDraft>;
  selection: Pick<
    UseAgentChatComposerEditorSelectionResult,
    | "rememberSelectionTarget"
    | "getRememberedSelectionTarget"
    | "setPendingInputState"
    | "getPendingInputState"
    | "clearPendingInputState"
    | "focusTextSegment"
    | "setPendingFocusTarget"
    | "resolveActiveTextSelection"
    | "resolveActiveTextSelectionRange"
    | "resolveSelectionTargetForLineBreak"
    | "focusTextSegmentWithMemory"
  >;
  slashMenuState: TextMenuState | null;
  referenceMenuState: ReferenceMenuState | null;
  skillMenuState: TextMenuState | null;
  pullRequestMenu: PullRequestMenuKeyboard;
  filteredSlashCommands: AgentSlashCommand[];
  filteredSkills: AgentSkillReference[];
  referenceMenuItems: ReferenceMenuItem[];
  activeSlashIndex: number;
  activeSkillIndex: number;
  activeReferenceIndex: number;
  closeMenus: () => void;
  syncMenusForSelectionTarget: (
    sourceDraft: AgentChatComposerDraft,
    selectionTarget: TextSelectionTarget | null,
  ) => void;
  moveActiveReferenceIndex: (direction: 1 | -1) => boolean;
  moveActiveSlashIndex: (direction: 1 | -1) => boolean;
  moveActiveSkillIndex: (direction: 1 | -1) => boolean;
  applyEditResult: ApplyEditResult;
  clearComposerContents: () => void;
  insertNewlineAtSelectionTarget: (selectionTarget: TextSelectionTarget | null) => void;
  selectSlashCommand: (command: AgentSlashCommand) => void;
  selectSkillReference: (skill: AgentSkillReference) => void;
  selectReference: (item: ReferenceMenuItem) => void;
  /** Turns the session links of pasted text into chips, or null when the composer offers no sessions. */
  resolvePastedText: ((text: string) => Promise<AgentChatComposerSegment[] | null>) | null;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
  prediction: ComposerPredictionKeyboard | null;
};

export const useAgentChatComposerEditorEvents = ({
  disabled,
  onDraftChange,
  onEditorInput,
  onAddFiles,
  primaryMode = "default",
  onSend,
  latestDraftRef,
  selection,
  slashMenuState,
  referenceMenuState,
  skillMenuState,
  pullRequestMenu,
  filteredSlashCommands,
  filteredSkills,
  referenceMenuItems,
  activeSlashIndex,
  activeSkillIndex,
  activeReferenceIndex,
  closeMenus,
  syncMenusForSelectionTarget,
  moveActiveReferenceIndex,
  moveActiveSlashIndex,
  moveActiveSkillIndex,
  applyEditResult,
  clearComposerContents,
  insertNewlineAtSelectionTarget,
  selectSlashCommand,
  selectSkillReference,
  selectReference,
  resolvePastedText,
  promptRecall,
  prediction,
}: UseAgentChatComposerEditorEventsArgs) => {
  const handleEditorInput = (root: HTMLDivElement): void => {
    const activeSelection = readActiveTextSelection(root);
    const nextDraft = parseComposerDraftFromRoot(root, latestDraftRef.current);
    const activeSelectionTarget = resolveSelectionTargetFromActiveSelection(
      nextDraft,
      activeSelection,
    );
    const nextSelectionTarget =
      activeSelectionTarget ??
      deriveTextSelectionTargetAfterInput(
        nextDraft,
        selection.getPendingInputState(),
        selection.getRememberedSelectionTarget(),
      );

    selection.rememberSelectionTarget(nextDraft, nextSelectionTarget);
    latestDraftRef.current = nextDraft;
    if (activeSelectionTarget) {
      selection.setPendingFocusTarget(null);
    } else if (nextSelectionTarget) {
      const didFocusSelectionTarget = selection.focusTextSegment(
        nextSelectionTarget.segmentId,
        nextSelectionTarget.offset,
      );
      selection.setPendingFocusTarget(didFocusSelectionTarget ? null : nextSelectionTarget);
    } else {
      selection.setPendingFocusTarget(null);
    }
    selection.clearPendingInputState();
    onDraftChange(nextDraft);
    onEditorInput();
    syncMenusForSelectionTarget(nextDraft, nextSelectionTarget);
  };

  /**
   * Turns the session links of text that the user just pasted into the chips that the host
   * confirms. The text is already in the draft, so a send during the check sends it as text.
   */
  const convertPastedText = (
    text: string,
    resolve: (text: string) => Promise<AgentChatComposerSegment[] | null>,
  ): void => {
    const readCaret = () =>
      resolveTextSelectionTarget(latestDraftRef.current, selection.getRememberedSelectionTarget());
    const caretAtPaste = readCaret();
    if (!caretAtPaste) return;
    void convertPastedSessionLinks({
      text,
      draftAtPaste: latestDraftRef.current,
      caretAtPaste,
      resolve,
      readCurrent: () => ({ draft: latestDraftRef.current, caret: readCaret() }),
    }).then(
      (result) => {
        if (result) applyEditResult(result);
      },
      (error) => {
        toast.error(SESSION_LINK_CHECK_FAILED_TITLE, {
          description: sessionLinkCheckFailedDescription(error),
        });
      },
    );
  };

  /** The caret of an event in the editor, which it repairs when the browser lost it. */
  const resolveCaret = (event: ComposerEditorEvent): TextSelectionTarget | null => {
    const sourceDraft = latestDraftRef.current;
    return resolveSelectionTargetFromActiveSelection(
      sourceDraft,
      selection.resolveActiveTextSelection(event.currentTarget, sourceDraft, event.target),
    );
  };

  const handleEditorPaste = (event: ComposerPasteEvent): void => {
    if (disabled) {
      return;
    }

    event.preventDefault();
    const imageFiles = readPastedImageFiles(event.clipboardData);
    if (imageFiles.length > 0) {
      selection.clearPendingInputState();
      closeMenus();
      onAddFiles(imageFiles);
      return;
    }

    if (!event.clipboardData.types.includes("text/plain")) {
      selection.clearPendingInputState();
      return;
    }

    const plainText = event.clipboardData.getData("text/plain");
    const caret = resolveCaret(event);
    selection.rememberSelectionTarget(latestDraftRef.current, caret);
    selection.setPendingInputState(caret && { ...caret, data: plainText });

    if (!replaceComposerSelectionWithText(event.currentTarget, plainText)) {
      return;
    }

    closeMenus();
    handleEditorInput(event.currentTarget);
    if (resolvePastedText) {
      convertPastedText(plainText, resolvePastedText);
    }
  };

  const handleEditorBeforeInput = (event: ComposerEditorEvent): void => {
    const caret = resolveCaret(event);
    selection.clearPendingInputState();
    if (caret) {
      selection.rememberSelectionTarget(latestDraftRef.current, caret);
    }
  };

  const syncMenusFromEvent = (event: ComposerEditorEvent): void => {
    const caret = resolveCaret(event);
    selection.rememberSelectionTarget(latestDraftRef.current, caret);
    syncMenusForSelectionTarget(latestDraftRef.current, caret);
  };

  const handleEditorKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (AUTOCOMPLETE_NAVIGATION_KEYS.has(event.key)) {
      return;
    }

    const sourceDraft = latestDraftRef.current;
    const activeSelection = readActiveTextSelection(event.currentTarget, event.target);
    const selectionTarget =
      resolveSelectionTargetFromActiveSelection(sourceDraft, activeSelection) ??
      resolveTextSelectionTarget(sourceDraft, selection.getRememberedSelectionTarget());

    selection.rememberSelectionTarget(sourceDraft, selectionTarget);
    syncMenusForSelectionTarget(sourceDraft, selectionTarget);
  };

  const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    handleComposerEditorKeyDown({
      event,
      root: event.currentTarget,
      sourceDraft: latestDraftRef.current,
      activeSelection: readActiveTextSelection(event.currentTarget, event.target),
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
      closeMenus,
      primaryMode,
      onSend,
      clearComposerContents,
      insertNewlineAtSelectionTarget,
      selectSlashCommand,
      selectSkillReference,
      selectReference,
      applyEditResult,
      promptRecall,
      prediction,
    });
  };

  return {
    handleEditorInput,
    handleEditorPaste,
    handleEditorBeforeInput,
    handleEditorFocus: syncMenusFromEvent,
    handleEditorClick: syncMenusFromEvent,
    handleEditorKeyUp,
    handleEditorKeyDown,
  };
};
