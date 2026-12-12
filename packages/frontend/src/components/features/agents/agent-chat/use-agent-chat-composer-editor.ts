import type {
  AgentMessageSubmitMode,
  PullRequestSearchItem,
  SessionDirectoryEntry,
} from "@openducktor/contracts";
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
  normalizeComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { PullRequestMenuKeyboard } from "./agent-chat-composer-editor-keydown";
import { closeComposerAutocompleteMenus } from "./agent-chat-composer-menu-state";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import { useAgentChatComposerEditorAutocomplete } from "./use-agent-chat-composer-editor-autocomplete";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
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
  onSend: (mode: AgentMessageSubmitMode) => void;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommands: AgentSlashCommand[];
  skills: AgentSkillReference[];
  subagents: AgentSubagentReference[];
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>;
  pullRequestSource: PullRequestPickerSource | null;
  /** The session mention scope, or null when the composer offers no sessions. */
  sessionMentionScope: SessionMentionScope | null;
  resolvePastedText: ((text: string) => Promise<AgentChatComposerSegment[] | null>) | null;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
};

type UseAgentChatComposerEditorResult = {
  filteredSlashCommands: AgentSlashCommand[];
  filteredSkills: AgentSkillReference[];
  referenceMenuItems: ReferenceMenuItem[];
  activeSlashIndex: number;
  activeSkillIndex: number;
  showSlashMenu: boolean;
  showSkillMenu: boolean;
  activeReferenceIndex: number;
  showReferenceMenu: boolean;
  fileSearchError: string | null;
  sessionSearchError: string | null;
  isFileSearchPending: boolean;
  isFileSearchLoading: boolean;
  pullRequestPicker: PullRequestPickerState | null;
  activePullRequestIndex: number;
  closePullRequestMenu: () => void;
  dismissPullRequestMenu: () => void;
  focusLastTextSegment: () => void;
  focusTextSegmentAt: (segmentId: string, offset: number) => void;
  selectPullRequest: (item: PullRequestSearchItem) => void;
  selectSlashCommand: (command: AgentSlashCommand) => void;
  selectSkillReference: (skill: AgentSkillReference) => void;
  selectSubagentReference: (subagent: AgentSubagentReference) => void;
  selectFileSearchResult: (result: AgentFileSearchResult) => void;
  selectSessionMention: (entry: SessionDirectoryEntry) => void;
  handleEditorInput: (root: HTMLDivElement) => void;
  handleEditorBeforeInput: (event: ReactFormEvent<HTMLDivElement>) => void;
  handleEditorPaste: (event: ReactClipboardEvent<HTMLDivElement>) => void;
  handleEditorFocus: (event: ReactFocusEvent<HTMLDivElement>) => void;
  handleEditorClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  handleEditorKeyUp: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  handleEditorKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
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
    showReferenceMenu,
    fileSearchError,
    sessionSearchError,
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

  const selectFileSearchResult = useCallback(
    (result: AgentFileSearchResult) => {
      if (!referenceMenuState) {
        return;
      }

      const sourceDraft = latestDraftRef.current;

      const didApply = applyEditResult(
        applyComposerDraftEdit(sourceDraft, {
          type: "insert_file_reference",
          textSegmentId: referenceMenuState.textSegmentId,
          rangeStart: referenceMenuState.rangeStart,
          rangeEnd: referenceMenuState.rangeEnd,
          file: result,
        }),
      );
      if (didApply) {
        closeReferenceMenu();
      }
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

  const selectSubagentReference = useCallback(
    (subagent: AgentSubagentReference) => {
      if (!referenceMenuState) {
        return;
      }

      const didApply = applyEditResult(
        applyComposerDraftEdit(latestDraftRef.current, {
          type: "insert_subagent_reference",
          textSegmentId: referenceMenuState.textSegmentId,
          rangeStart: referenceMenuState.rangeStart,
          rangeEnd: referenceMenuState.rangeEnd,
          subagent,
        }),
      );
      if (didApply) {
        closeReferenceMenu();
      }
    },
    [applyEditResult, closeReferenceMenu, referenceMenuState],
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

  const selectSessionMention = useCallback(
    (entry: SessionDirectoryEntry) => {
      if (!referenceMenuState) {
        return;
      }

      const didApply = applyEditResult(
        applyComposerDraftEdit(latestDraftRef.current, {
          type: "insert_session_mention",
          textSegmentId: referenceMenuState.textSegmentId,
          rangeStart: referenceMenuState.rangeStart,
          rangeEnd: referenceMenuState.rangeEnd,
          session: entry.address,
          label: entry.displayName,
        }),
      );
      if (didApply) {
        closeReferenceMenu();
      }
    },
    [applyEditResult, closeReferenceMenu, referenceMenuState],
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
    selectSubagentReference,
    selectFileSearchResult,
    selectSessionMention,
    resolvePastedText,
    promptRecall,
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

  return {
    filteredSlashCommands,
    filteredSkills,
    referenceMenuItems,
    activeSlashIndex,
    activeSkillIndex,
    showSlashMenu,
    showSkillMenu,
    activeReferenceIndex,
    showReferenceMenu,
    fileSearchError,
    sessionSearchError,
    isFileSearchPending,
    isFileSearchLoading,
    pullRequestPicker,
    activePullRequestIndex,
    closePullRequestMenu,
    dismissPullRequestMenu,
    focusLastTextSegment,
    focusTextSegmentAt,
    selectPullRequest,
    selectSlashCommand,
    selectSkillReference,
    selectSubagentReference,
    selectFileSearchResult,
    selectSessionMention,
    handleEditorInput,
    handleEditorBeforeInput,
    handleEditorPaste,
    handleEditorFocus,
    handleEditorClick,
    handleEditorKeyUp,
    handleEditorKeyDown,
  };
};
