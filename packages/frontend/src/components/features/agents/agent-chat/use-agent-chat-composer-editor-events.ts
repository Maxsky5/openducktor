import type { AgentMessageSubmitMode, SessionDirectoryEntry } from "@openducktor/contracts";
import {
  convertPastedSessionLinks,
  SESSION_LINK_CHECK_FAILED_TITLE,
  sessionLinkCheckFailedDescription,
} from "@openducktor/frontend-core/drafts/session-link-paste";
import { toast } from "sonner";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import {
  type MutableRefObject,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
} from "react";
import { z } from "zod";
import { classifyAttachment } from "@openducktor/frontend-core/drafts/agent-chat-attachments";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  type applyComposerDraftEdit,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  handleComposerEditorKeyDown,
  type PullRequestMenuKeyboard,
} from "./agent-chat-composer-editor-keydown";
import { closeComposerAutocompleteMenus } from "./agent-chat-composer-menu-state";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import {
  getComposerContentRoot,
  replaceComposerSelectionWithText,
} from "./agent-chat-composer-selection";
import {
  AUTOCOMPLETE_NAVIGATION_KEYS,
  type ReferenceMenuState,
  type SkillMenuState,
  type SlashMenuState,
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

type ComposerBeforeInputEvent = {
  currentTarget: HTMLDivElement;
  target: EventTarget;
  nativeEvent: Event;
  preventDefault(): void;
};

type ComposerPasteEvent = {
  clipboardData: DataTransfer;
  currentTarget: HTMLDivElement;
  target: EventTarget;
  preventDefault(): void;
};

const isPastedImageFile = (file: File, mime?: string): boolean => {
  return classifyAttachment({ name: file.name, mime: mime || file.type }) === "image";
};

const readPastedImageFilesFromItems = (clipboardData: DataTransfer): File[] => {
  const files: File[] = [];
  for (const item of Array.from(clipboardData.items ?? [])) {
    if (item.kind !== "file") {
      continue;
    }

    const file = item.getAsFile();
    if (!file || !isPastedImageFile(file, item.type)) {
      continue;
    }

    files.push(file);
  }

  return files;
};

const readPastedImageFilesFromFiles = (clipboardData: DataTransfer): File[] => {
  const files: File[] = [];
  for (const file of Array.from(clipboardData.files ?? [])) {
    if (!isPastedImageFile(file)) {
      continue;
    }

    files.push(file);
  }

  return files;
};

const readPastedImageFiles = (clipboardData: DataTransfer): File[] => {
  const itemFiles = readPastedImageFilesFromItems(clipboardData);
  if (itemFiles.length > 0) {
    return itemFiles;
  }

  return readPastedImageFilesFromFiles(clipboardData);
};

const selectComposerContents = (root: HTMLElement): boolean => {
  const contentRoot = getComposerContentRoot(root);
  const selection = root.ownerDocument.defaultView?.getSelection() ?? globalThis.getSelection?.();
  if (!contentRoot || !selection) {
    return false;
  }

  const range = root.ownerDocument.createRange();
  range.selectNodeContents(contentRoot);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
};

const isComposerContentFullySelected = (root: HTMLElement): boolean => {
  const contentRoot = getComposerContentRoot(root);
  const selection = root.ownerDocument.defaultView?.getSelection() ?? globalThis.getSelection?.();
  if (!contentRoot || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return false;
  }

  const selectionRange = selection.getRangeAt(0);
  const fullRange = root.ownerDocument.createRange();
  fullRange.selectNodeContents(contentRoot);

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
  onSend: (mode: AgentMessageSubmitMode) => void;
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
  slashMenuState: SlashMenuState | null;
  referenceMenuState: ReferenceMenuState | null;
  skillMenuState: SkillMenuState | null;
  pullRequestMenu: PullRequestMenuKeyboard;
  filteredSlashCommands: AgentSlashCommand[];
  filteredSkills: AgentSkillReference[];
  referenceMenuItems: ReferenceMenuItem[];
  activeSlashIndex: number;
  activeSkillIndex: number;
  activeReferenceIndex: number;
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
  syncMenusForSelectionTarget: (
    sourceDraft: AgentChatComposerDraft,
    selectionTarget: TextSelectionTarget | null,
  ) => void;
  moveActiveReferenceIndex: (direction: 1 | -1) => boolean;
  moveActiveSlashIndex: (direction: 1 | -1) => boolean;
  moveActiveSkillIndex: (direction: 1 | -1) => boolean;
  applyEditResult: ApplyEditResult;
  clearComposerContents: () => boolean;
  insertNewlineAtSelectionTarget: (selectionTarget: TextSelectionTarget | null) => boolean;
  selectSlashCommand: (command: AgentSlashCommand) => void;
  selectSkillReference: (skill: AgentSkillReference) => void;
  selectSubagentReference: (subagent: AgentSubagentReference) => void;
  selectFileSearchResult: (result: AgentFileSearchResult) => void;
  selectSessionMention: (entry: SessionDirectoryEntry) => void;
  /** Turns the session links of pasted text into chips, or null when the composer offers no sessions. */
  resolvePastedText: ((text: string) => Promise<AgentChatComposerSegment[] | null>) | null;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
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
  closeSlashMenu,
  closeReferenceMenu,
  closeSkillMenu,
  closePullRequestMenu,
  syncMenusForSelectionTarget,
  moveActiveReferenceIndex,
  moveActiveSlashIndex,
  moveActiveSkillIndex,
  applyEditResult,
  clearComposerContents,
  insertNewlineAtSelectionTarget,
  selectSlashCommand,
  selectSkillReference,
  selectSubagentReference,
  selectFileSearchResult,
  selectSessionMention,
  resolvePastedText,
  promptRecall,
}: UseAgentChatComposerEditorEventsArgs) => {
  const handleEditorInput = useCallback(
    (root: HTMLDivElement) => {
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
    },
    [latestDraftRef, onDraftChange, onEditorInput, selection, syncMenusForSelectionTarget],
  );

  /**
   * Turns the session links of text that the user just pasted into the chips that the host
   * confirms. The text is already in the draft, so a send during the check sends it as text.
   */
  const convertPastedText = useCallback(
    (text: string, resolve: (text: string) => Promise<AgentChatComposerSegment[] | null>) => {
      const caretAtPaste = resolveTextSelectionTarget(
        latestDraftRef.current,
        selection.getRememberedSelectionTarget(),
      );
      if (!caretAtPaste) return;
      void convertPastedSessionLinks({
        text,
        draftAtPaste: latestDraftRef.current,
        caretAtPaste,
        resolve,
        readCurrent: () => ({
          draft: latestDraftRef.current,
          caret: resolveTextSelectionTarget(
            latestDraftRef.current,
            selection.getRememberedSelectionTarget(),
          ),
        }),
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
    },
    [applyEditResult, latestDraftRef, selection],
  );

  const handleEditorPaste = useCallback(
    (event: ComposerPasteEvent) => {
      if (disabled) {
        return;
      }

      const imageFiles = readPastedImageFiles(event.clipboardData);
      if (imageFiles.length > 0) {
        event.preventDefault();
        selection.clearPendingInputState();
        closeComposerAutocompleteMenus({
          closeSlashMenu,
          closeReferenceMenu,
          closeSkillMenu,
          closePullRequestMenu,
        });
        onAddFiles(imageFiles);
        return;
      }

      const clipboardTypes = Array.from(event.clipboardData.types ?? []);
      const hasPlainText = clipboardTypes.includes("text/plain");
      if (!hasPlainText) {
        event.preventDefault();
        selection.clearPendingInputState();
        return;
      }

      event.preventDefault();

      const plainText = event.clipboardData.getData("text/plain");
      const sourceDraft = latestDraftRef.current;
      const activeSelection = selection.resolveActiveTextSelection(
        event.currentTarget,
        sourceDraft,
        event.target,
      );
      const selectionTarget = resolveSelectionTargetFromActiveSelection(
        sourceDraft,
        activeSelection,
      );
      selection.rememberSelectionTarget(sourceDraft, selectionTarget);
      selection.setPendingInputState(
        selectionTarget
          ? {
              ...selectionTarget,
              inputType: "insertFromPaste",
              data: plainText,
            }
          : null,
      );

      if (!replaceComposerSelectionWithText(event.currentTarget, plainText)) {
        return;
      }

      closeComposerAutocompleteMenus({
        closeSlashMenu,
        closeReferenceMenu,
        closeSkillMenu,
        closePullRequestMenu,
      });
      handleEditorInput(event.currentTarget);
      if (resolvePastedText) {
        convertPastedText(plainText, resolvePastedText);
      }
    },
    [
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
      closeSlashMenu,
      convertPastedText,
      disabled,
      handleEditorInput,
      latestDraftRef,
      onAddFiles,
      resolvePastedText,
      selection,
    ],
  );

  const handleEditorBeforeInput = useCallback(
    (event: ComposerBeforeInputEvent) => {
      const sourceDraft = latestDraftRef.current;
      const activeSelection = selection.resolveActiveTextSelection(
        event.currentTarget,
        sourceDraft,
        event.target,
      );
      const inputTypeResult = z
        .string()
        .safeParse("inputType" in event.nativeEvent ? event.nativeEvent.inputType : null);
      const dataResult = z
        .string()
        .safeParse("data" in event.nativeEvent ? event.nativeEvent.data : null);
      const inputType = inputTypeResult.success ? inputTypeResult.data : null;
      const data = dataResult.success ? dataResult.data : null;
      const selectionTarget = resolveSelectionTargetFromActiveSelection(
        sourceDraft,
        activeSelection,
      );

      if (selectionTarget) {
        selection.rememberSelectionTarget(sourceDraft, selectionTarget);
        selection.setPendingInputState({
          ...selectionTarget,
          inputType,
          data,
        });
      } else {
        selection.clearPendingInputState();
      }

      if (inputType !== "insertLineBreak" && inputType !== "insertParagraph") {
        if (
          (inputType === "deleteContentBackward" ||
            inputType === "deleteContentForward" ||
            inputType === "deleteByCut") &&
          isComposerContentFullySelected(event.currentTarget)
        ) {
          event.preventDefault();
          void clearComposerContents();
        }
        return;
      }

      event.preventDefault();
      closeComposerAutocompleteMenus({
        closeSlashMenu,
        closeReferenceMenu,
        closeSkillMenu,
        closePullRequestMenu,
      });

      void insertNewlineAtSelectionTarget(
        selection.resolveSelectionTargetForLineBreak(
          event.currentTarget,
          sourceDraft,
          activeSelection,
        ),
      );
    },
    [
      clearComposerContents,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
      closeSlashMenu,
      insertNewlineAtSelectionTarget,
      latestDraftRef,
      selection,
    ],
  );

  const syncMenusFromRoot = useCallback(
    (
      root: HTMLDivElement,
      sourceDraft: AgentChatComposerDraft,
      eventTarget?: EventTarget | null,
    ) => {
      const activeSelection = selection.resolveActiveTextSelection(root, sourceDraft, eventTarget);
      const selectionTarget = resolveSelectionTargetFromActiveSelection(
        sourceDraft,
        activeSelection,
      );
      selection.rememberSelectionTarget(sourceDraft, selectionTarget);
      syncMenusForSelectionTarget(sourceDraft, selectionTarget);
    },
    [selection, syncMenusForSelectionTarget],
  );

  const handleEditorFocus = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      syncMenusFromRoot(event.currentTarget, latestDraftRef.current, event.target);
    },
    [latestDraftRef, syncMenusFromRoot],
  );

  const handleEditorClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      syncMenusFromRoot(event.currentTarget, latestDraftRef.current, event.target);
    },
    [latestDraftRef, syncMenusFromRoot],
  );

  const handleEditorKeyUp = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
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
    },
    [latestDraftRef, selection, syncMenusForSelectionTarget],
  );

  const handleEditorKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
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
        closeSlashMenu,
        closeReferenceMenu,
        closeSkillMenu,
        closePullRequestMenu,
        primaryMode,
        onSend,
        clearComposerContents,
        insertNewlineAtSelectionTarget,
        selectSlashCommand,
        selectSkillReference,
        selectSubagentReference,
        selectFileSearchResult,
        selectSessionMention,
        applyEditResult,
        promptRecall,
      });
    },
    [
      activeReferenceIndex,
      activeSlashIndex,
      activeSkillIndex,
      applyEditResult,
      clearComposerContents,
      closeReferenceMenu,
      closeSlashMenu,
      closeSkillMenu,
      closePullRequestMenu,
      disabled,
      referenceMenuState,
      filteredSlashCommands,
      filteredSkills,
      referenceMenuItems,
      insertNewlineAtSelectionTarget,
      latestDraftRef,
      moveActiveReferenceIndex,
      moveActiveSlashIndex,
      moveActiveSkillIndex,
      primaryMode,
      onSend,
      promptRecall,
      pullRequestMenu,
      selectFileSearchResult,
      selectSessionMention,
      selectSlashCommand,
      selectSkillReference,
      selectSubagentReference,
      selection,
      skillMenuState,
      slashMenuState,
    ],
  );

  return {
    handleEditorInput,
    handleEditorPaste,
    handleEditorBeforeInput,
    handleEditorFocus,
    handleEditorClick,
    handleEditorKeyUp,
    handleEditorKeyDown,
  };
};
