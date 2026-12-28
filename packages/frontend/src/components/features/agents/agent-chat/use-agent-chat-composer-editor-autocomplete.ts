import { useStableMenuRows } from "@openducktor/frontend-core/sessions/composer/use-stable-menu-rows";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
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

/** The text after the trigger of a menu, such as `/fix`, and its place in the draft. */
export type TextMenuState = {
  textSegmentId: string;
  query: string;
  rangeStart: number;
  rangeEnd: number;
};

export type ReferenceMenuState = TextMenuState & {
  results: AgentFileSearchResult[];
  isLoading: boolean;
  error: string | null;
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

type InternalTextMenuState = TextMenuState & {
  availabilityContext: AutocompleteAvailabilityContext;
};

type InternalReferenceMenuState = ReferenceMenuState & {
  availabilityContext: AutocompleteAvailabilityContext;
  showLoadingIndicator: boolean;
};

type TriggerMatch = Omit<TextMenuState, "textSegmentId">;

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
  menuState: TextMenuState | null,
  segmentId: string,
  match: TriggerMatch,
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
  slashMenuState: TextMenuState | null;
  referenceMenuState: ReferenceMenuState | null;
  skillMenuState: TextMenuState | null;
  filteredSlashCommands: AgentSlashCommand[];
  filteredSkills: AgentSkillReference[];
  referenceMenuItems: ReferenceMenuItem[];
  activeSlashIndex: number;
  activeSkillIndex: number;
  showSlashMenu: boolean;
  showSkillMenu: boolean;
  /** Names the open `/` menu with its query. */
  slashMenuKey: string | null;
  /** Names the open `$` menu with its query. */
  skillMenuKey: string | null;
  activeReferenceIndex: number;
  showReferenceMenu: boolean;
  fileSearchError: string | null;
  sessionSearchError: string | null;
  modelResults: ModelMentionResults;
  isFileSearchPending: boolean;
  isFileSearchLoading: boolean;
  pullRequestMenuState: TextMenuState | null;
  pullRequestPicker: PullRequestPickerState | null;
  /** The rows of the `#` picker that the user can insert. */
  pullRequestItems: PullRequestSearchItem[];
  activePullRequestIndex: number;
  /** Closes the menus of all triggers. */
  closeMenus: () => void;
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
const openMenuKey = (state: TextMenuState | null): string | null =>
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

/** A menu whose rows only depend on the text after its trigger. */
const useTextMenu = (
  availabilityContext: AutocompleteAvailabilityContext,
  isAvailable: (context: AutocompleteAvailabilityContext) => boolean,
) => {
  const [storedState, setStoredState] = useState<InternalTextMenuState | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const state = availableMenuState(storedState, availabilityContext, isAvailable);
  const close = (): void => {
    setActiveIndex(0);
    setStoredState(null);
  };
  /** Shows the menu for the trigger at the caret, or closes it without one. */
  const sync = (textSegmentId: string, match: TriggerMatch | null): void => {
    if (!match) {
      close();
      return;
    }
    // A key that changes no text, such as Shift, also syncs the menus. The active row stays then.
    if (isSameTextMenuRequest(state, textSegmentId, match)) {
      return;
    }
    setActiveIndex(0);
    setStoredState({ textSegmentId, ...match, availabilityContext });
  };
  return { state, activeIndex: state ? activeIndex : 0, setActiveIndex, close, sync };
};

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
  const [referenceMenuState, setReferenceMenuState] = useState<InternalReferenceMenuState | null>(
    null,
  );
  const [activeReferenceIndex, setActiveReferenceIndex] = useState(0);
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

  const slashMenu = useTextMenu(availabilityContext, isSlashMenuAvailable);
  const skillMenu = useTextMenu(availabilityContext, isSkillMenuAvailable);
  const pullRequestMenu = useTextMenu(availabilityContext, isPullRequestMenuAvailable);
  const effectiveReferenceMenuState = availableMenuState(
    referenceMenuState,
    availabilityContext,
    isReferenceMenuAvailable,
  );
  const pullRequestPicker = usePullRequestPicker(
    pullRequestSource,
    pullRequestMenu.state?.query ?? null,
  );
  const pullRequestItems =
    pullRequestPicker?.kind === "results" ? pullRequestPicker.items : NO_PULL_REQUESTS;

  const slashQuery = slashMenu.state?.query ?? null;
  const matchingSlashCommands = useMemo(
    () => (slashQuery === null ? [] : filterSlashCommands(slashCommands, slashQuery)),
    [slashQuery, slashCommands],
  );
  const slashMenuKey = openMenuKey(slashMenu.state);
  const filteredSlashCommands = useStableMenuRows(matchingSlashCommands, slashMenuKey);

  const skillQuery = skillMenu.state?.query ?? null;
  const matchingSkills = useMemo(
    () => (skillQuery === null ? [] : filterSkills(skills, skillQuery)),
    [skillQuery, skills],
  );
  const skillMenuKey = openMenuKey(skillMenu.state);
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

  const closeReferenceMenu = (): void => {
    invalidateFileSearchRequest();
    setActiveReferenceIndex(0);
    setReferenceMenuState(null);
  };

  const closeMenus = (): void => {
    slashMenu.close();
    closeReferenceMenu();
    skillMenu.close();
    pullRequestMenu.close();
  };

  const dismissPullRequestMenu = (): void => {
    if (pullRequestMenu.state) {
      const { textSegmentId, rangeStart } = pullRequestMenu.state;
      dismissedPullRequestTriggerRef.current = { textSegmentId, rangeStart };
    }
    pullRequestMenu.close();
  };

  const syncPullRequestMenu = (textSegmentId: string, match: TriggerMatch | null): void => {
    const dismissed = dismissedPullRequestTriggerRef.current;
    if (
      match &&
      dismissed?.textSegmentId === textSegmentId &&
      dismissed.rangeStart === match.rangeStart
    ) {
      pullRequestMenu.close();
      return;
    }
    dismissedPullRequestTriggerRef.current = null;
    pullRequestMenu.sync(textSegmentId, match);
  };

  const syncReferenceMenu = (textSegmentId: string, match: TriggerMatch | null): void => {
    if (!match || !isReferenceTriggerAvailable(availabilityContext, match.query)) {
      closeReferenceMenu();
      return;
    }

    if (isSameTextMenuRequest(effectiveReferenceMenuState, textSegmentId, match)) {
      return;
    }

    invalidateFileSearchRequest();
    const requestId = fileSearchRequestIdRef.current;
    setActiveReferenceIndex(0);
    setReferenceMenuState((previousState) => ({
      textSegmentId,
      ...match,
      results:
        previousState?.textSegmentId === textSegmentId &&
        previousState.availabilityContext === availabilityContext
          ? previousState.results
          : [],
      isLoading: supportsFileSearch,
      showLoadingIndicator: false,
      error: null,
      availabilityContext,
    }));

    if (!supportsFileSearch) {
      return;
    }

    fileSearchLoadingTimerRef.current = setTimeout(() => {
      setReferenceMenuState((state) => state && { ...state, showLoadingIndicator: true });
    }, FILE_SEARCH_LOADING_INDICATOR_DELAY_MS);

    const settle = (outcome: Partial<Pick<ReferenceMenuState, "results" | "error">>): void => {
      if (fileSearchRequestIdRef.current !== requestId) {
        return;
      }
      clearFileSearchLoadingTimer();
      setReferenceMenuState(
        (state) => state && { ...state, isLoading: false, showLoadingIndicator: false, ...outcome },
      );
    };
    fileSearchDebounceTimerRef.current = setTimeout(() => {
      fileSearchDebounceTimerRef.current = null;
      void searchFilesRef
        .current(match.query)
        .then((results) => settle({ results }))
        .catch((error) =>
          settle({ error: error instanceof Error ? error.message : FILE_SEARCH_FAILED_MESSAGE }),
        );
    }, FILE_SEARCH_DEBOUNCE_MS);
  };

  const syncMenusForSelectionTarget = (
    sourceDraft: AgentChatComposerDraft,
    selectionTarget: TextSelectionTarget | null,
  ): void => {
    const target = resolveTextSelectionTarget(sourceDraft, selectionTarget);
    const segment = target && findTextSegment(sourceDraft, target.segmentId);
    if (!target || !segment) {
      closeMenus();
      return;
    }

    const readMatch = (
      isAvailable: (context: AutocompleteAvailabilityContext) => boolean,
      readTrigger: typeof readFileTriggerMatchForDraft,
    ): TriggerMatch | null =>
      isAvailable(availabilityContext)
        ? readTrigger(sourceDraft, segment.id, target.offset, segment.text)
        : null;
    slashMenu.sync(segment.id, readMatch(isSlashMenuAvailable, readSlashTriggerMatchForDraft));
    syncReferenceMenu(
      segment.id,
      readMatch(isReferenceMenuAvailable, readFileTriggerMatchForDraft),
    );
    skillMenu.sync(segment.id, readMatch(isSkillMenuAvailable, readSkillTriggerMatchForDraft));
    syncPullRequestMenu(
      segment.id,
      readMatch(isPullRequestMenuAvailable, readPullRequestTriggerMatchForDraft),
    );
  };

  return {
    slashMenuState: slashMenu.state,
    referenceMenuState: effectiveReferenceMenuState,
    skillMenuState: skillMenu.state,
    filteredSlashCommands,
    filteredSkills,
    referenceMenuItems,
    activeSlashIndex: slashMenu.activeIndex,
    activeSkillIndex: skillMenu.activeIndex,
    showSlashMenu: slashMenu.state !== null,
    showSkillMenu: skillMenu.state !== null,
    slashMenuKey,
    skillMenuKey,
    activeReferenceIndex: effectiveReferenceMenuState ? activeReferenceIndex : 0,
    showReferenceMenu: effectiveReferenceMenuState !== null,
    fileSearchError: effectiveReferenceMenuState?.error ?? null,
    sessionSearchError: sessionResults.error,
    modelResults,
    isFileSearchPending:
      (effectiveReferenceMenuState?.isLoading ?? false) || sessionResults.isPending,
    isFileSearchLoading: effectiveReferenceMenuState?.showLoadingIndicator ?? false,
    pullRequestMenuState: pullRequestMenu.state,
    pullRequestPicker,
    pullRequestItems,
    activePullRequestIndex: Math.min(
      pullRequestMenu.activeIndex,
      Math.max(0, pullRequestItems.length - 1),
    ),
    closeMenus,
    closePullRequestMenu: pullRequestMenu.close,
    dismissPullRequestMenu,
    syncMenusForSelectionTarget,
    moveActiveReferenceIndex: (direction) =>
      moveActiveIndex(referenceMenuItems.length, direction, setActiveReferenceIndex),
    moveActiveSlashIndex: (direction) =>
      moveActiveIndex(filteredSlashCommands.length, direction, slashMenu.setActiveIndex),
    moveActiveSkillIndex: (direction) =>
      moveActiveIndex(filteredSkills.length, direction, skillMenu.setActiveIndex),
    moveActivePullRequestIndex: (direction) =>
      moveActiveIndex(pullRequestItems.length, direction, pullRequestMenu.setActiveIndex),
  };
};
