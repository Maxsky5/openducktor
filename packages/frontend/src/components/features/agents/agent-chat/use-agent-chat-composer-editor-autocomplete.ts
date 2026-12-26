import { useStableMenuRows } from "@openducktor/frontend-core/sessions/composer/use-stable-menu-rows";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentChatComposerDraft,
  AgentChatFileTriggerMatch,
  AgentChatSkillTriggerMatch,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  findTextSegment,
  readFileTriggerMatchForDraft,
  readPullRequestTriggerMatchForDraft,
  readSkillTriggerMatchForDraft,
  readSlashTriggerMatchForDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type {
  PullRequestPickerSource,
  PullRequestPickerState,
} from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { usePullRequestPicker } from "@openducktor/frontend-core/sessions/composer/use-pull-request-picker";
import type { PullRequestSearchItem } from "@openducktor/contracts";
import {
  resolveTextSelectionTarget,
  type TextSelectionTarget,
} from "./use-agent-chat-composer-editor-selection";
import {
  useModelMentionResults,
  type ModelMentionResults,
} from "@openducktor/frontend-core/sessions/composer/model-mentions";
import {
  buildReferenceMenuItems,
  filterSkills,
  isReferenceTriggerAvailable,
  filterSlashCommands,
  filterSubagents,
  type ReferenceMenuItem,
} from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import {
  type SessionMentionScope,
  useSessionMentionResults,
} from "@openducktor/frontend-core/sessions/composer/session-mentions";

export type SlashMenuState = {
  textSegmentId: string;
  query: string;
  rangeStart: number;
  rangeEnd: number;
};

export type ReferenceMenuState = {
  textSegmentId: string;
  query: string;
  rangeStart: number;
  rangeEnd: number;
  results: AgentFileSearchResult[];
  isLoading: boolean;
  error: string | null;
};

export type SkillMenuState = {
  textSegmentId: string;
  query: string;
  rangeStart: number;
  rangeEnd: number;
};

export type PullRequestMenuState = {
  textSegmentId: string;
  query: string;
  rangeStart: number;
  rangeEnd: number;
};

type AutocompleteAvailabilityContext = {
  disabled: boolean;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  supportsPullRequestReferences: boolean;
  supportsSessionOrModelMentions: boolean;
  hasSessionMentionContext: boolean;
};

type InternalSlashMenuState = SlashMenuState & {
  availabilityContext: AutocompleteAvailabilityContext;
};

type InternalReferenceMenuState = ReferenceMenuState & {
  availabilityContext: AutocompleteAvailabilityContext;
  requestId: number;
  showLoadingIndicator: boolean;
};

type InternalSkillMenuState = SkillMenuState & {
  availabilityContext: AutocompleteAvailabilityContext;
};

type InternalPullRequestMenuState = PullRequestMenuState & {
  availabilityContext: AutocompleteAvailabilityContext;
};

/** The `#` text that the user closed with Escape. It stays closed while the caret stays in it. */
type DismissedPullRequestTrigger = { textSegmentId: string; rangeStart: number };

export const AUTOCOMPLETE_NAVIGATION_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "Enter",
  "Tab",
  "Escape",
]);

const NO_PULL_REQUESTS: PullRequestSearchItem[] = [];
const FILE_SEARCH_FAILED_MESSAGE = "Failed to search files.";
const FILE_SEARCH_DEBOUNCE_MS = 100;
const FILE_SEARCH_LOADING_INDICATOR_DELAY_MS = 500;

const isSameTextMenuRequest = (
  menuState: { textSegmentId: string; query: string; rangeStart: number; rangeEnd: number } | null,
  segmentId: string,
  match: AgentChatFileTriggerMatch | AgentChatSkillTriggerMatch,
): boolean => {
  if (!menuState) {
    return false;
  }

  return (
    menuState.textSegmentId === segmentId &&
    menuState.query === match.query &&
    menuState.rangeStart === match.rangeStart &&
    menuState.rangeEnd === match.rangeEnd
  );
};

const moveActiveIndex = (
  itemCount: number,
  direction: 1 | -1,
  setIndex: Dispatch<SetStateAction<number>>,
): boolean => {
  if (itemCount === 0) {
    return false;
  }

  setIndex((current) => {
    if (direction > 0) {
      return (current + 1) % itemCount;
    }

    return current === 0 ? itemCount - 1 : current - 1;
  });
  return true;
};

type UseAgentChatComposerEditorAutocompleteArgs = {
  disabled: boolean;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommands: AgentSlashCommand[];
  skills: AgentSkillReference[];
  subagents: AgentSubagentReference[];
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>;
  /** Where `#` finds pull requests, or null when this editor has no `#` picker. */
  pullRequestSource: PullRequestPickerSource | null;
  /** Where `@` can find sessions or models. */
  sessionMentionScope: SessionMentionScope | null;
};

export type UseAgentChatComposerEditorAutocompleteResult = {
  slashMenuState: SlashMenuState | null;
  referenceMenuState: ReferenceMenuState | null;
  skillMenuState: SkillMenuState | null;
  filteredSlashCommands: AgentSlashCommand[];
  filteredSkills: AgentSkillReference[];
  filteredSubagents: AgentSubagentReference[];
  referenceMenuItems: ReferenceMenuItem[];
  activeSlashIndex: number;
  activeSkillIndex: number;
  showSlashMenu: boolean;
  showSkillMenu: boolean;
  /** Names the open `/` menu with its query. */
  slashMenuKey: string | null;
  /** Names the open `$` menu with its query. */
  skillMenuKey: string | null;
  fileSearchResults: AgentFileSearchResult[];
  activeReferenceIndex: number;
  showReferenceMenu: boolean;
  fileSearchError: string | null;
  sessionSearchError: string | null;
  modelResults: ModelMentionResults;
  isFileSearchPending: boolean;
  isFileSearchLoading: boolean;
  pullRequestMenuState: PullRequestMenuState | null;
  pullRequestPicker: PullRequestPickerState | null;
  /** The rows of the `#` picker that the user can insert. */
  pullRequestItems: PullRequestSearchItem[];
  activePullRequestIndex: number;
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
  /** Closes the `#` picker until the caret leaves its `#` text. */
  dismissPullRequestMenu: () => void;
  syncMenusForSelectionTarget: (
    sourceDraft: AgentChatComposerDraft,
    selectionTarget: TextSelectionTarget | null,
  ) => void;
  moveActiveReferenceIndex: (direction: 1 | -1) => boolean;
  moveActiveSlashIndex: (direction: 1 | -1) => boolean;
  moveActiveSkillIndex: (direction: 1 | -1) => boolean;
  moveActivePullRequestIndex: (direction: 1 | -1) => boolean;
};

const isPullRequestMenuAvailable = (context: AutocompleteAvailabilityContext): boolean =>
  !context.disabled && context.supportsPullRequestReferences;

const isSlashMenuAvailable = (context: AutocompleteAvailabilityContext): boolean =>
  !context.disabled && context.supportsSlashCommands;

const isReferenceMenuAvailable = (context: AutocompleteAvailabilityContext): boolean =>
  !context.disabled &&
  (context.supportsFileSearch ||
    context.supportsSubagentReferences ||
    context.supportsSessionOrModelMentions);

const isSkillMenuAvailable = (context: AutocompleteAvailabilityContext): boolean =>
  !context.disabled && context.supportsSkillReferences;

/** Names an open menu with its query. */
const openMenuKey = (state: SlashMenuState | SkillMenuState | null): string | null =>
  state && JSON.stringify([state.textSegmentId, state.rangeStart, state.query]);

// A menu opened under other availability settings is closed.
const availableMenuState = <State extends { availabilityContext: AutocompleteAvailabilityContext }>(
  state: State | null,
  availabilityContext: AutocompleteAvailabilityContext,
  isAvailable: (context: AutocompleteAvailabilityContext) => boolean,
): State | null =>
  isAvailable(availabilityContext) && state?.availabilityContext === availabilityContext
    ? state
    : null;

export const useAgentChatComposerEditorAutocomplete = ({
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
}: UseAgentChatComposerEditorAutocompleteArgs): UseAgentChatComposerEditorAutocompleteResult => {
  const supportsPullRequestReferences = pullRequestSource !== null;
  const supportsSessionOrModelMentions = sessionMentionScope !== null;
  const [slashMenuState, setSlashMenuState] = useState<InternalSlashMenuState | null>(null);
  const [activeSlashIndex, setActiveSlashIndex] = useState(0);
  const [skillMenuState, setSkillMenuState] = useState<InternalSkillMenuState | null>(null);
  const [activeSkillIndex, setActiveSkillIndex] = useState(0);
  const [referenceMenuState, setReferenceMenuState] = useState<InternalReferenceMenuState | null>(
    null,
  );
  const [activeReferenceIndex, setActiveReferenceIndex] = useState(0);
  const [pullRequestMenuState, setPullRequestMenuState] =
    useState<InternalPullRequestMenuState | null>(null);
  const [activePullRequestIndex, setActivePullRequestIndex] = useState(0);
  const dismissedPullRequestTriggerRef = useRef<DismissedPullRequestTrigger | null>(null);
  const fileSearchRequestIdRef = useRef(0);
  const fileSearchDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileSearchLoadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchFilesRef = useRef(searchFiles);
  useEffect(() => {
    searchFilesRef.current = searchFiles;
  }, [searchFiles]);
  const hasSessionMentionContext = sessionMentionScope?.directory?.context != null;
  const availabilityContext = useMemo<AutocompleteAvailabilityContext>(
    () => ({
      disabled,
      supportsSlashCommands,
      supportsFileSearch,
      supportsSkillReferences,
      supportsSubagentReferences,
      supportsPullRequestReferences,
      supportsSessionOrModelMentions,
      hasSessionMentionContext,
    }),
    [
      disabled,
      hasSessionMentionContext,
      supportsFileSearch,
      supportsPullRequestReferences,
      supportsSessionOrModelMentions,
      supportsSkillReferences,
      supportsSlashCommands,
      supportsSubagentReferences,
    ],
  );

  const effectiveSlashMenuState = availableMenuState(
    slashMenuState,
    availabilityContext,
    isSlashMenuAvailable,
  );
  const effectiveReferenceMenuState = availableMenuState(
    referenceMenuState,
    availabilityContext,
    isReferenceMenuAvailable,
  );
  const effectiveSkillMenuState = availableMenuState(
    skillMenuState,
    availabilityContext,
    isSkillMenuAvailable,
  );

  const effectivePullRequestMenuState = availableMenuState(
    pullRequestMenuState,
    availabilityContext,
    isPullRequestMenuAvailable,
  );
  const pullRequestPicker = usePullRequestPicker(
    pullRequestSource,
    effectivePullRequestMenuState?.query ?? null,
  );
  const pullRequestItems =
    pullRequestPicker?.kind === "results" ? pullRequestPicker.items : NO_PULL_REQUESTS;

  const matchingSlashCommands = useMemo(() => {
    if (!effectiveSlashMenuState) {
      return [];
    }
    return filterSlashCommands(slashCommands, effectiveSlashMenuState.query);
  }, [effectiveSlashMenuState, slashCommands]);
  const slashMenuKey = openMenuKey(effectiveSlashMenuState);
  const filteredSlashCommands = useStableMenuRows(matchingSlashCommands, slashMenuKey);

  const matchingSkills = useMemo(() => {
    if (!effectiveSkillMenuState) {
      return [];
    }
    return filterSkills(skills, effectiveSkillMenuState.query);
  }, [effectiveSkillMenuState, skills]);
  const skillMenuKey = openMenuKey(effectiveSkillMenuState);
  const filteredSkills = useStableMenuRows(matchingSkills, skillMenuKey);

  const filteredSubagents = useMemo(() => {
    if (!effectiveReferenceMenuState || !supportsSubagentReferences) {
      return [];
    }
    return filterSubagents(subagents, effectiveReferenceMenuState.query);
  }, [effectiveReferenceMenuState, subagents, supportsSubagentReferences]);

  // Session and model results load independently of the file search.
  const sessionResults = useSessionMentionResults(
    sessionMentionScope,
    effectiveReferenceMenuState?.query ?? null,
  );
  const modelResults = useModelMentionResults(
    sessionMentionScope,
    effectiveReferenceMenuState?.query ?? null,
  );
  const referenceMenuItems = useMemo(
    () =>
      buildReferenceMenuItems({
        sessions: sessionResults.entries,
        models: modelResults.items,
        subagents: filteredSubagents,
        files: effectiveReferenceMenuState?.results ?? [],
        query: effectiveReferenceMenuState?.query ?? "",
      }),
    [effectiveReferenceMenuState, filteredSubagents, sessionResults.entries, modelResults.items],
  );

  const closeSlashMenu = useCallback(() => {
    setSlashMenuState(null);
  }, []);

  const clearFileSearchLoadingTimer = useCallback(() => {
    const timer = fileSearchLoadingTimerRef.current;
    if (timer === null) {
      return;
    }

    clearTimeout(timer);
    fileSearchLoadingTimerRef.current = null;
  }, []);

  const clearFileSearchDebounceTimer = useCallback(() => {
    const timer = fileSearchDebounceTimerRef.current;
    if (timer === null) {
      return;
    }

    clearTimeout(timer);
    fileSearchDebounceTimerRef.current = null;
  }, []);

  const invalidateFileSearchRequest = useCallback(() => {
    fileSearchRequestIdRef.current += 1;
    clearFileSearchDebounceTimer();
    clearFileSearchLoadingTimer();
  }, [clearFileSearchDebounceTimer, clearFileSearchLoadingTimer]);

  useEffect(() => invalidateFileSearchRequest, [availabilityContext, invalidateFileSearchRequest]);

  const closeReferenceMenu = useCallback(() => {
    invalidateFileSearchRequest();
    setActiveReferenceIndex(0);
    setReferenceMenuState(null);
  }, [invalidateFileSearchRequest]);

  const closeSkillMenu = useCallback(() => {
    setActiveSkillIndex(0);
    setSkillMenuState(null);
  }, []);

  const closePullRequestMenu = useCallback(() => {
    setActivePullRequestIndex(0);
    setPullRequestMenuState(null);
  }, []);

  const dismissPullRequestMenu = useCallback(() => {
    if (effectivePullRequestMenuState) {
      dismissedPullRequestTriggerRef.current = {
        textSegmentId: effectivePullRequestMenuState.textSegmentId,
        rangeStart: effectivePullRequestMenuState.rangeStart,
      };
    }
    closePullRequestMenu();
  }, [closePullRequestMenu, effectivePullRequestMenuState]);

  const updatePullRequestMenuForText = useCallback(
    (
      sourceDraft: AgentChatComposerDraft,
      segmentId: string,
      text: string,
      caretOffset: number | null,
    ) => {
      const match =
        !isPullRequestMenuAvailable(availabilityContext) || caretOffset === null
          ? null
          : readPullRequestTriggerMatchForDraft(sourceDraft, segmentId, caretOffset, text);
      const dismissed = dismissedPullRequestTriggerRef.current;
      if (
        match &&
        dismissed?.textSegmentId === segmentId &&
        dismissed.rangeStart === match.rangeStart
      ) {
        closePullRequestMenu();
        return;
      }
      dismissedPullRequestTriggerRef.current = null;
      if (!match) {
        closePullRequestMenu();
        return;
      }
      if (isSameTextMenuRequest(effectivePullRequestMenuState, segmentId, match)) {
        return;
      }
      setActivePullRequestIndex(0);
      setPullRequestMenuState({
        textSegmentId: segmentId,
        query: match.query,
        rangeStart: match.rangeStart,
        rangeEnd: match.rangeEnd,
        availabilityContext,
      });
    },
    [availabilityContext, closePullRequestMenu, effectivePullRequestMenuState],
  );

  const updateSlashMenuForText = useCallback(
    (
      sourceDraft: AgentChatComposerDraft,
      segmentId: string,
      text: string,
      caretOffset: number | null,
    ) => {
      if (disabled || !supportsSlashCommands || caretOffset === null) {
        setActiveSlashIndex(0);
        setSlashMenuState(null);
        return;
      }

      const match = readSlashTriggerMatchForDraft(sourceDraft, segmentId, caretOffset, text);
      if (!match) {
        setActiveSlashIndex(0);
        setSlashMenuState(null);
        return;
      }

      setActiveSlashIndex(0);
      setSlashMenuState({
        textSegmentId: segmentId,
        query: match.query,
        rangeStart: match.rangeStart,
        rangeEnd: match.rangeEnd,
        availabilityContext,
      });
    },
    [availabilityContext, disabled, supportsSlashCommands],
  );

  const updateReferenceMenuForText = useCallback(
    (
      sourceDraft: AgentChatComposerDraft,
      segmentId: string,
      text: string,
      caretOffset: number | null,
    ) => {
      if (!isReferenceMenuAvailable(availabilityContext) || caretOffset === null) {
        closeReferenceMenu();
        return;
      }

      const match = readFileTriggerMatchForDraft(sourceDraft, segmentId, caretOffset, text);
      if (!match || !isReferenceTriggerAvailable(availabilityContext, match.query)) {
        closeReferenceMenu();
        return;
      }

      if (isSameTextMenuRequest(effectiveReferenceMenuState, segmentId, match)) {
        return;
      }

      const requestAvailabilityContext = availabilityContext;
      invalidateFileSearchRequest();
      const requestId = fileSearchRequestIdRef.current;
      setActiveReferenceIndex(0);
      setReferenceMenuState((previousState) => ({
        textSegmentId: segmentId,
        query: match.query,
        rangeStart: match.rangeStart,
        rangeEnd: match.rangeEnd,
        results:
          previousState &&
          previousState.textSegmentId === segmentId &&
          previousState.availabilityContext === requestAvailabilityContext
            ? previousState.results
            : [],
        isLoading: true,
        showLoadingIndicator: false,
        error: null,
        availabilityContext: requestAvailabilityContext,
        requestId,
      }));

      if (!supportsFileSearch) {
        setReferenceMenuState({
          textSegmentId: segmentId,
          query: match.query,
          rangeStart: match.rangeStart,
          rangeEnd: match.rangeEnd,
          results: [],
          isLoading: false,
          showLoadingIndicator: false,
          error: null,
          availabilityContext: requestAvailabilityContext,
          requestId,
        });
        return;
      }

      fileSearchLoadingTimerRef.current = setTimeout(() => {
        if (fileSearchRequestIdRef.current !== requestId) {
          return;
        }

        setReferenceMenuState((previousState) => {
          if (!previousState || previousState.requestId !== requestId || !previousState.isLoading) {
            return previousState;
          }

          return {
            ...previousState,
            showLoadingIndicator: true,
          };
        });
      }, FILE_SEARCH_LOADING_INDICATOR_DELAY_MS);

      fileSearchDebounceTimerRef.current = setTimeout(() => {
        fileSearchDebounceTimerRef.current = null;
        if (fileSearchRequestIdRef.current !== requestId) {
          return;
        }

        void searchFilesRef
          .current(match.query)
          .then((results) => {
            if (fileSearchRequestIdRef.current !== requestId) {
              return;
            }
            clearFileSearchLoadingTimer();
            setReferenceMenuState({
              textSegmentId: segmentId,
              query: match.query,
              rangeStart: match.rangeStart,
              rangeEnd: match.rangeEnd,
              results,
              isLoading: false,
              showLoadingIndicator: false,
              error: null,
              availabilityContext: requestAvailabilityContext,
              requestId,
            });
          })
          .catch((error) => {
            if (fileSearchRequestIdRef.current !== requestId) {
              return;
            }
            clearFileSearchLoadingTimer();
            setReferenceMenuState((previousState) => ({
              textSegmentId: segmentId,
              query: match.query,
              rangeStart: match.rangeStart,
              rangeEnd: match.rangeEnd,
              results: previousState?.results ?? [],
              isLoading: false,
              showLoadingIndicator: false,
              error: error instanceof Error ? error.message : FILE_SEARCH_FAILED_MESSAGE,
              availabilityContext: requestAvailabilityContext,
              requestId,
            }));
          });
      }, FILE_SEARCH_DEBOUNCE_MS);
    },
    [
      availabilityContext,
      clearFileSearchLoadingTimer,
      closeReferenceMenu,
      effectiveReferenceMenuState,
      invalidateFileSearchRequest,
      supportsFileSearch,
    ],
  );

  const updateSkillMenuForText = useCallback(
    (
      sourceDraft: AgentChatComposerDraft,
      segmentId: string,
      text: string,
      caretOffset: number | null,
    ) => {
      if (disabled || !supportsSkillReferences || caretOffset === null) {
        closeSkillMenu();
        return;
      }

      const match = readSkillTriggerMatchForDraft(sourceDraft, segmentId, caretOffset, text);
      if (!match) {
        closeSkillMenu();
        return;
      }

      if (isSameTextMenuRequest(effectiveSkillMenuState, segmentId, match)) {
        return;
      }

      setActiveSkillIndex(0);
      setSkillMenuState({
        textSegmentId: segmentId,
        query: match.query,
        rangeStart: match.rangeStart,
        rangeEnd: match.rangeEnd,
        availabilityContext,
      });
    },
    [
      availabilityContext,
      closeSkillMenu,
      disabled,
      effectiveSkillMenuState,
      supportsSkillReferences,
    ],
  );

  const syncMenusForSelectionTarget = useCallback(
    (sourceDraft: AgentChatComposerDraft, selectionTarget: TextSelectionTarget | null) => {
      const resolvedSelectionTarget = resolveTextSelectionTarget(sourceDraft, selectionTarget);
      if (!resolvedSelectionTarget) {
        closeSlashMenu();
        closeReferenceMenu();
        closeSkillMenu();
        closePullRequestMenu();
        return;
      }

      const segment = findTextSegment(sourceDraft, resolvedSelectionTarget.segmentId);
      if (!segment) {
        closeSlashMenu();
        closeReferenceMenu();
        closeSkillMenu();
        closePullRequestMenu();
        return;
      }

      updateSlashMenuForText(sourceDraft, segment.id, segment.text, resolvedSelectionTarget.offset);
      updateReferenceMenuForText(
        sourceDraft,
        segment.id,
        segment.text,
        resolvedSelectionTarget.offset,
      );
      updateSkillMenuForText(sourceDraft, segment.id, segment.text, resolvedSelectionTarget.offset);
      updatePullRequestMenuForText(
        sourceDraft,
        segment.id,
        segment.text,
        resolvedSelectionTarget.offset,
      );
    },
    [
      closePullRequestMenu,
      closeReferenceMenu,
      closeSkillMenu,
      closeSlashMenu,
      updatePullRequestMenuForText,
      updateReferenceMenuForText,
      updateSkillMenuForText,
      updateSlashMenuForText,
    ],
  );

  const moveActiveReferenceIndex = useCallback(
    (direction: 1 | -1) => {
      return moveActiveIndex(referenceMenuItems.length, direction, setActiveReferenceIndex);
    },
    [referenceMenuItems],
  );

  const moveActiveSlashIndex = useCallback(
    (direction: 1 | -1) => {
      return moveActiveIndex(filteredSlashCommands.length, direction, setActiveSlashIndex);
    },
    [filteredSlashCommands],
  );

  const moveActiveSkillIndex = useCallback(
    (direction: 1 | -1) => {
      return moveActiveIndex(filteredSkills.length, direction, setActiveSkillIndex);
    },
    [filteredSkills],
  );

  const moveActivePullRequestIndex = useCallback(
    (direction: 1 | -1) => {
      return moveActiveIndex(pullRequestItems.length, direction, setActivePullRequestIndex);
    },
    [pullRequestItems],
  );

  return {
    slashMenuState: effectiveSlashMenuState,
    referenceMenuState: effectiveReferenceMenuState,
    skillMenuState: effectiveSkillMenuState,
    filteredSlashCommands,
    filteredSkills,
    filteredSubagents,
    referenceMenuItems,
    activeSlashIndex: effectiveSlashMenuState ? activeSlashIndex : 0,
    activeSkillIndex: effectiveSkillMenuState ? activeSkillIndex : 0,
    showSlashMenu: effectiveSlashMenuState !== null,
    showSkillMenu: effectiveSkillMenuState !== null,
    slashMenuKey,
    skillMenuKey,
    fileSearchResults: effectiveReferenceMenuState?.results ?? [],
    activeReferenceIndex: effectiveReferenceMenuState ? activeReferenceIndex : 0,
    showReferenceMenu: effectiveReferenceMenuState !== null,
    fileSearchError: effectiveReferenceMenuState?.error ?? null,
    sessionSearchError: sessionResults.error,
    modelResults,
    isFileSearchPending:
      (effectiveReferenceMenuState?.isLoading ?? false) || sessionResults.isPending,
    isFileSearchLoading: effectiveReferenceMenuState?.showLoadingIndicator ?? false,
    pullRequestMenuState: effectivePullRequestMenuState,
    pullRequestPicker,
    pullRequestItems,
    activePullRequestIndex: Math.min(
      activePullRequestIndex,
      Math.max(0, pullRequestItems.length - 1),
    ),
    closeSlashMenu,
    closeReferenceMenu,
    closeSkillMenu,
    closePullRequestMenu,
    dismissPullRequestMenu,
    syncMenusForSelectionTarget,
    moveActiveReferenceIndex,
    moveActiveSlashIndex,
    moveActiveSkillIndex,
    moveActivePullRequestIndex,
  };
};
