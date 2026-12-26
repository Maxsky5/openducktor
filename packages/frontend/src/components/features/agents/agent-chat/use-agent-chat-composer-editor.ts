import type { AgentMessageSubmitMode, PullRequestSearchItem } from "@openducktor/contracts";
import type {
  PullRequestPickerSource,
  PullRequestPickerState,
} from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import {
  type ClipboardEvent as ReactClipboardEvent,
  type FocusEvent as ReactFocusEvent,
  type FormEvent as ReactFormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  applyComposerDraftEdit,
  createTextSegment,
  acceptedPredictionDraft,
  normalizeComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { PullRequestMenuKeyboard } from "./agent-chat-composer-editor-keydown";
import { closeComposerAutocompleteMenus } from "./agent-chat-composer-menu-state";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import { useAgentChatComposerEditorAutocomplete } from "./use-agent-chat-composer-editor-autocomplete";
import {
  referenceDraftEdit,
  type ReferenceMenuItem,
} from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import { useAgentChatComposerEditorEvents } from "./use-agent-chat-composer-editor-events";
import {
  resolveTextSelectionTarget,
  type TextSelectionTarget,
  useAgentChatComposerEditorSelection,
} from "./use-agent-chat-composer-editor-selection";

type UseAgentChatComposerEditorArgs = {
  draft: AgentChatComposerDraft;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  onAddFiles: (files: File[]) => void;
  editorRef: RefObject<HTMLDivElement | null>;
  selectionMemoryRef?: RefObject<TextSelectionTarget | null> | undefined;
  disabled: boolean;
  onEditorInput: () => void;
  primaryMode?: AgentMessageSubmitMode;
  onSend: ((mode: AgentMessageSubmitMode) => void) | null;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommands: AgentSlashCommand[];
  skills: AgentSkillReference[];
  subagents: AgentSubagentReference[];
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>;
  pullRequestSource: PullRequestPickerSource | null;
  sessionMentionScope: SessionMentionScope | null;
  resolvePastedText: ((text: string) => Promise<AgentChatComposerSegment[] | null>) | null;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
  /** The prediction that the empty composer offers, or null. */
  prediction?: ComposerPredictionModel | null | undefined;
};

type UseAgentChatComposerEditorResult = {
  filteredSlashCommands: AgentSlashCommand[];
  filteredSkills: AgentSkillReference[];
  referenceMenuItems: ReferenceMenuItem[];
  activeSlashIndex: number;
  activeSkillIndex: number;
  showSlashMenu: boolean;
  showSkillMenu: boolean;
  slashMenuKey: string | null;
  skillMenuKey: string | null;
  activeReferenceIndex: number;
  showReferenceMenu: boolean;
  filesOnly: boolean;
  fileSearchError: string | null;
  sessionSearchError: string | null;
  modelResults: import("@openducktor/frontend-core/sessions/composer/model-mentions").ModelMentionResults;
  isFileSearchPending: boolean;
  isFileSearchLoading: boolean;
  pullRequestPicker: PullRequestPickerState | null;
  activePullRequestIndex: number;
  closePullRequestMenu: () => void;
  dismissPullRequestMenu: () => void;
  focusLastTextSegment: () => void;
  removeChip: (segmentId: string) => void;
  focusTextSegmentAt: (segmentId: string, offset: number) => void;
  selectPullRequest: (item: PullRequestSearchItem) => void;
  selectSlashCommand: (command: AgentSlashCommand) => void;
  selectSkillReference: (skill: AgentSkillReference) => void;
  selectReference: (item: ReferenceMenuItem) => void;
  handleEditorInput: (root: HTMLDivElement) => void;
  handleEditorBeforeInput: (event: ReactFormEvent<HTMLDivElement>) => void;
  handleEditorPaste: (event: ReactClipboardEvent<HTMLDivElement>) => void;
  handleEditorFocus: (event: ReactFocusEvent<HTMLDivElement>) => void;
  handleEditorClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  handleEditorKeyUp: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  handleEditorKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  /** Puts the offered prediction in an empty draft, with the caret at its end. */
  acceptPrediction: () => void;
};

export const useAgentChatComposerEditor = ({
  draft,
  onDraftChange,
  onAddFiles,
  editorRef,
  selectionMemoryRef,
  disabled,
  onEditorInput,
  primaryMode = "default",
  onSend,
  supportsSlashCommands,
  supportsFileSearch,
  supportsSkillReferences,
  supportsSubagentReferences,
  slashCommands,
  skills,
  subagents,
  searchFiles,
  pullRequestSource,
  sessionMentionScope,
  resolvePastedText,
  promptRecall,
  prediction = null,
}: UseAgentChatComposerEditorArgs): UseAgentChatComposerEditorResult => {
  const latestDraftRef = useRef(draft);

  useLayoutEffect(() => {
    latestDraftRef.current = draft;
  }, [draft]);

  const selection = useAgentChatComposerEditorSelection({ editorRef, selectionMemoryRef });
  const {
    rememberSelectionTarget,
    getRememberedSelectionTarget,
    clearPendingInputState,
    focusTextSegment,
    setPendingFocusTarget,
    focusLastTextSegment: focusLastTextSegmentFromSelection,
  } = selection;
  const autocomplete = useAgentChatComposerEditorAutocomplete({
    disabled,
    supportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
    slashCommands,
    skills,
    subagents,
    searchFiles,
    pullRequestSource,
    sessionMentionScope,
  });
  const {
    slashMenuState,
    referenceMenuState,
    skillMenuState,
    filteredSlashCommands,
    filteredSkills,
    referenceMenuItems,
    activeSlashIndex,
    activeSkillIndex,
    activeReferenceIndex,
    showSlashMenu,
    showSkillMenu,
    slashMenuKey,
    skillMenuKey,
    showReferenceMenu,
    fileSearchError,
    sessionSearchError,
    modelResults,
    isFileSearchPending,
    isFileSearchLoading,
    pullRequestMenuState,
    pullRequestPicker,
    pullRequestItems,
    activePullRequestIndex,
    dismissPullRequestMenu,
    moveActivePullRequestIndex,
    closeSlashMenu,
    closeReferenceMenu,
    closeSkillMenu,
    closePullRequestMenu,
    syncMenusForSelectionTarget,
    moveActiveReferenceIndex,
    moveActiveSlashIndex,
    moveActiveSkillIndex,
  } = autocomplete;

  const applyEditResult = useCallback(
    (result: ReturnType<typeof applyComposerDraftEdit>) => {
      if (!result) {
        return false;
      }

      clearPendingInputState();
      latestDraftRef.current = result.draft;
      rememberSelectionTarget(result.draft, result.focusTarget);

      onDraftChange(result.draft);
      onEditorInput();

      if (result.focusTarget) {
        focusTextSegment(result.focusTarget.segmentId, result.focusTarget.offset);
        setPendingFocusTarget(result.focusTarget);
      } else {
        setPendingFocusTarget(null);
      }
      return true;
    },
    [
      clearPendingInputState,
      focusTextSegment,
      onDraftChange,
      onEditorInput,
      rememberSelectionTarget,
      setPendingFocusTarget,
    ],
  );

  const insertNewlineAtSelectionTarget = useCallback(
    (selectionTarget: TextSelectionTarget | null) => {
      const resolvedSelectionTarget = resolveTextSelectionTarget(
        latestDraftRef.current,
        selectionTarget ?? getRememberedSelectionTarget(),
      );
      if (!resolvedSelectionTarget) {
        return false;
      }

      const didApply = applyEditResult(
        applyComposerDraftEdit(latestDraftRef.current, {
          type: "insert_newline",
          segmentId: resolvedSelectionTarget.segmentId,
          caretOffset: resolvedSelectionTarget.offset,
        }),
      );
      if (!didApply) {
        return false;
      }

      closeComposerAutocompleteMenus({
        closeSlashMenu,
        closeReferenceMenu,
        closeSkillMenu,
        closePullRequestMenu,
      });
      return true;
    },
    [
      applyEditResult,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
      closeSlashMenu,
      getRememberedSelectionTarget,
    ],
  );

  const clearComposerContents = useCallback(() => {
    const nextDraft = normalizeComposerDraft({
      ...latestDraftRef.current,
      segments: [createTextSegment("")],
    });
    const firstSegment = nextDraft.segments[0];
    if (firstSegment?.kind !== "text") {
      return false;
    }

    const didApply = applyEditResult({
      draft: nextDraft,
      focusTarget: {
        segmentId: firstSegment.id,
        offset: 0,
      },
    });
    if (!didApply) {
      return false;
    }

    closeComposerAutocompleteMenus({
      closeSlashMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closePullRequestMenu,
    });
    return true;
  }, [applyEditResult, closePullRequestMenu, closeReferenceMenu, closeSkillMenu, closeSlashMenu]);

  const predictionText = prediction?.text ?? null;
  const acceptPrediction = useCallback(() => {
    if (predictionText === null) return;
    // A key or a click can come after the user typed, so the prediction never joins other content.
    const draft = acceptedPredictionDraft(latestDraftRef.current, predictionText);
    const segment = draft?.segments[0];
    if (draft && segment)
      applyEditResult({
        draft,
        focusTarget: { segmentId: segment.id, offset: predictionText.length },
      });
  }, [applyEditResult, predictionText]);
  const predictionKeyboard = useMemo(
    () => (prediction ? { accept: acceptPrediction, dismiss: prediction.suppress } : null),
    [acceptPrediction, prediction],
  );

  const selectSlashCommand = useCallback(
    (command: AgentSlashCommand) => {
      if (!slashMenuState) {
        return;
      }

      const sourceDraft = latestDraftRef.current;

      const didApply = applyEditResult(
        applyComposerDraftEdit(sourceDraft, {
          type: "insert_slash_command",
          textSegmentId: slashMenuState.textSegmentId,
          rangeStart: slashMenuState.rangeStart,
          rangeEnd: slashMenuState.rangeEnd,
          command,
        }),
      );
      if (didApply) {
        closeSlashMenu();
      }
    },
    [applyEditResult, closeSlashMenu, slashMenuState],
  );

  const selectReference = useCallback(
    (item: ReferenceMenuItem) => {
      if (!referenceMenuState) return;
      const { textSegmentId, rangeStart, rangeEnd } = referenceMenuState;
      const edit = referenceDraftEdit(item, { textSegmentId, rangeStart, rangeEnd });
      if (applyEditResult(applyComposerDraftEdit(latestDraftRef.current, edit)))
        closeReferenceMenu();
    },
    [applyEditResult, closeReferenceMenu, referenceMenuState],
  );
  const selectSkillReference = useCallback(
    (skill: AgentSkillReference) => {
      if (!skillMenuState) {
        return;
      }

      const didApply = applyEditResult(
        applyComposerDraftEdit(latestDraftRef.current, {
          type: "insert_skill_reference",
          textSegmentId: skillMenuState.textSegmentId,
          rangeStart: skillMenuState.rangeStart,
          rangeEnd: skillMenuState.rangeEnd,
          skill,
        }),
      );
      if (didApply) {
        closeSkillMenu();
      }
    },
    [applyEditResult, closeSkillMenu, skillMenuState],
  );

  const selectPullRequest = useCallback(
    (item: PullRequestSearchItem) => {
      if (!pullRequestMenuState) {
        return;
      }

      const didApply = applyEditResult(
        applyComposerDraftEdit(latestDraftRef.current, {
          type: "insert_pull_request_reference",
          textSegmentId: pullRequestMenuState.textSegmentId,
          rangeStart: pullRequestMenuState.rangeStart,
          rangeEnd: pullRequestMenuState.rangeEnd,
          pullRequest: { number: item.number, title: item.title, url: item.url },
        }),
      );
      if (didApply) {
        closePullRequestMenu();
      }
    },
    [applyEditResult, closePullRequestMenu, pullRequestMenuState],
  );

  const pullRequestMenu = useMemo<PullRequestMenuKeyboard>(
    () => ({
      state: pullRequestMenuState,
      items: pullRequestItems,
      activeIndex: activePullRequestIndex,
      moveActiveIndex: moveActivePullRequestIndex,
      select: selectPullRequest,
      dismiss: dismissPullRequestMenu,
    }),
    [
      activePullRequestIndex,
      dismissPullRequestMenu,
      moveActivePullRequestIndex,
      pullRequestItems,
      pullRequestMenuState,
      selectPullRequest,
    ],
  );

  const {
    handleEditorInput,
    handleEditorBeforeInput,
    handleEditorPaste,
    handleEditorFocus,
    handleEditorClick,
    handleEditorKeyUp,
    handleEditorKeyDown,
  } = useAgentChatComposerEditorEvents({
    disabled,
    onDraftChange,
    onEditorInput,
    onAddFiles,
    primaryMode,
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
    selectReference,
    resolvePastedText,
    promptRecall,
    prediction: predictionKeyboard,
  });

  const focusLastTextSegment = useCallback(() => {
    focusLastTextSegmentFromSelection(latestDraftRef.current);
  }, [focusLastTextSegmentFromSelection]);

  const focusTextSegmentAt = useCallback(
    (segmentId: string, offset: number) => {
      selection.focusTextSegmentWithMemory(segmentId, offset, latestDraftRef.current);
    },
    [selection],
  );

  const retryModels = modelResults.retry;
  return {
    filteredSlashCommands,
    filteredSkills,
    referenceMenuItems,
    activeSlashIndex,
    activeSkillIndex,
    showSlashMenu,
    showSkillMenu,
    slashMenuKey,
    skillMenuKey,
    activeReferenceIndex,
    showReferenceMenu,
    filesOnly: !supportsSubagentReferences && !(referenceMenuState?.query && sessionMentionScope),
    fileSearchError,
    sessionSearchError,
    modelResults: retryModels
      ? {
          ...modelResults,
          retry: () => {
            const caret = getRememberedSelectionTarget();
            if (caret) focusTextSegmentAt(caret.segmentId, caret.offset);
            retryModels();
          },
        }
      : modelResults,
    isFileSearchPending,
    isFileSearchLoading,
    pullRequestPicker,
    activePullRequestIndex,
    closePullRequestMenu,
    dismissPullRequestMenu,
    focusLastTextSegment,
    focusTextSegmentAt,
    removeChip: (segmentId) => {
      const current = latestDraftRef.current;
      const segment = current.segments.find((item) => item.id === segmentId);
      const type =
        segment?.kind === "model_mention" ? "remove_model_mention" : "remove_terminal_excerpt";
      applyEditResult(applyComposerDraftEdit(current, { type, segmentId }));
    },
    selectPullRequest,
    selectSlashCommand,
    selectSkillReference,
    selectReference,
    handleEditorInput,
    handleEditorBeforeInput,
    handleEditorPaste,
    handleEditorFocus,
    handleEditorClick,
    handleEditorKeyUp,
    handleEditorKeyDown,
    acceptPrediction,
  };
};
