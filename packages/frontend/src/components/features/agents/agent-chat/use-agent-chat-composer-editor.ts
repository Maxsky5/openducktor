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
  useLayoutEffect,
  useRef,
} from "react";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEdit,
  type AgentChatComposerSegment,
  applyComposerDraftEdit,
  createTextSegment,
  acceptedPredictionDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { PullRequestMenuKeyboard } from "./agent-chat-composer-editor-keydown";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import {
  type TextMenuState,
  useAgentChatComposerEditorAutocomplete,
} from "./use-agent-chat-composer-editor-autocomplete";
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
    closeMenus,
    closePullRequestMenu,
    syncMenusForSelectionTarget,
    moveActiveReferenceIndex,
    moveActiveSlashIndex,
    moveActiveSkillIndex,
  } = autocomplete;

  const applyEditResult = (result: ReturnType<typeof applyComposerDraftEdit>): boolean => {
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
    }
    setPendingFocusTarget(result.focusTarget);
    return true;
  };

  const insertNewlineAtSelectionTarget = (selectionTarget: TextSelectionTarget | null): void => {
    const target = resolveTextSelectionTarget(
      latestDraftRef.current,
      selectionTarget ?? getRememberedSelectionTarget(),
    );
    if (!target) {
      return;
    }

    const result = applyComposerDraftEdit(latestDraftRef.current, {
      type: "insert_newline",
      segmentId: target.segmentId,
      caretOffset: target.offset,
    });
    if (applyEditResult(result)) {
      closeMenus();
    }
  };

  const clearComposerContents = (): void => {
    const segment = createTextSegment("");
    applyEditResult({
      draft: { ...latestDraftRef.current, segments: [segment] },
      focusTarget: { segmentId: segment.id, offset: 0 },
    });
    closeMenus();
  };

  const predictionText = prediction?.text ?? null;
  const acceptPrediction = (): void => {
    if (predictionText === null) return;
    // A key or a click can come after the user typed, so the prediction never joins other content.
    const draft = acceptedPredictionDraft(latestDraftRef.current, predictionText);
    const segment = draft?.segments[0];
    if (draft && segment)
      applyEditResult({
        draft,
        focusTarget: { segmentId: segment.id, offset: predictionText.length },
      });
  };

  /** Replaces the trigger text of an open menu with the row that the user picked. */
  const insertFromMenu = (
    menu: TextMenuState | null,
    toEdit: (
      range: Pick<TextMenuState, "textSegmentId" | "rangeStart" | "rangeEnd">,
    ) => AgentChatComposerDraftEdit,
  ): void => {
    if (!menu) {
      return;
    }

    const { textSegmentId, rangeStart, rangeEnd } = menu;
    const edit = toEdit({ textSegmentId, rangeStart, rangeEnd });
    if (applyEditResult(applyComposerDraftEdit(latestDraftRef.current, edit))) {
      closeMenus();
    }
  };

  const selectSlashCommand = (command: AgentSlashCommand): void =>
    insertFromMenu(slashMenuState, (range) => ({
      ...range,
      type: "insert_slash_command",
      command,
    }));

  const selectReference = (item: ReferenceMenuItem): void =>
    insertFromMenu(referenceMenuState, (range) => referenceDraftEdit(item, range));

  const selectSkillReference = (skill: AgentSkillReference): void =>
    insertFromMenu(skillMenuState, (range) => ({
      ...range,
      type: "insert_skill_reference",
      skill,
    }));

  const selectPullRequest = ({ number, title, url }: PullRequestSearchItem): void =>
    insertFromMenu(pullRequestMenuState, (range) => ({
      ...range,
      type: "insert_pull_request_reference",
      pullRequest: { number, title, url },
    }));

  const pullRequestMenu: PullRequestMenuKeyboard = {
    state: pullRequestMenuState,
    items: pullRequestItems,
    activeIndex: activePullRequestIndex,
    moveActiveIndex: moveActivePullRequestIndex,
    select: selectPullRequest,
    dismiss: dismissPullRequestMenu,
  };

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
    prediction: prediction && { accept: acceptPrediction, dismiss: prediction.suppress },
  });

  const focusTextSegmentAt = (segmentId: string, offset: number): void => {
    selection.focusTextSegmentWithMemory(segmentId, offset, latestDraftRef.current);
  };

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
    focusLastTextSegment: () => selection.focusLastTextSegment(latestDraftRef.current),
    focusTextSegmentAt,
    removeChip: (segmentId) => {
      applyEditResult(
        applyComposerDraftEdit(latestDraftRef.current, { type: "remove_chip", segmentId }),
      );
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
