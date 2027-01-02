import {
  type ModelMentionResults,
  useModelMentionResults,
} from "@openducktor/frontend-core/sessions/composer/model-mentions";
import type { PullRequestSearchItem, SessionDirectoryEntry } from "@openducktor/contracts";
import type { AgentFileSearchResult } from "@openducktor/core";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  buildReferenceMenuItems,
  referenceMenuError,
  filterSkills,
  filterSlashCommands,
  filterSubagents,
} from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import type { SessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import {
  PULL_REQUEST_PICKER_TEXT,
  type PullRequestPickerSource,
  type PullRequestPickerState,
  pullRequestPickerNoticeText,
} from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { usePullRequestPicker } from "@openducktor/frontend-core/sessions/composer/use-pull-request-picker";
import {
  type SessionMentionResults,
  type SessionMentionScope,
  useSessionMentionResults,
} from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { useStableMenuRows } from "@openducktor/frontend-core/sessions/composer/use-stable-menu-rows";
import { useEffect, useMemo, useState } from "react";
import { REPOSITORY_SETTINGS_ELSEWHERE } from "@/features/repository-settings-elsewhere";
import {
  type ComposerSuggestion,
  type ComposerTrigger,
  toReferenceSuggestion,
} from "./composer-segments";

/** The rows that the suggestion list shows at most. Typing narrows a long catalog. */
const MAX_SUGGESTIONS = 30;
const SEARCH_DEBOUNCE_MS = 150;

export type ComposerSuggestions = {
  items: ComposerSuggestion[];
  /** True while the file search for the `@` query runs. */
  isLoading: boolean;
  /** More rows load after the shown rows. */
  loadsLateRows: boolean;
  /** Why the catalog or file search failed, or null. */
  error: string | null;
  /** Reads a failed catalog again, when the failure allows a retry. */
  retry: (() => void) | null;
  /** A note that is no failure, such as a pull request search without a match. */
  notice: string | null;
  /** False while a fast pull request read runs, so the list does not show for a moment. */
  visible: boolean;
};

type SuggestionListStatus = Omit<ComposerSuggestions, "items">;

const NO_STATUS: SuggestionListStatus = {
  isLoading: false,
  loadsLateRows: false,
  error: null,
  retry: null,
  notice: null,
  visible: true,
};

const NONE: ComposerSuggestions = { ...NO_STATUS, items: [] };

export function useModelSuggestions(
  scope: SessionMentionScope,
  trigger: ComposerTrigger | null,
): ComposerSuggestions {
  const models = useModelMentionResults(scope, trigger?.query ?? null);
  return useMemo(
    () => ({
      ...NO_STATUS,
      ...models,
      items: models.items.slice(0, MAX_SUGGESTIONS),
      retry: models.retry ?? null,
    }),
    [models],
  );
}

/** A list that does not show, for a field without a trigger. */
export const HIDDEN_SUGGESTIONS: ComposerSuggestions = { ...NONE, visible: false };

const toPullRequestSuggestion = (pullRequest: PullRequestSearchItem): ComposerSuggestion => ({
  kind: "pull_request",
  id: `pull-request:${pullRequest.url}`,
  pullRequest,
});

/**
 * The loading, failure, and notice rows of the `#` picker for its state, with the same rules as
 * on desktop. The rows of a `results` state come from `usePullRequestSuggestions`.
 */
export const pullRequestListStatus = (
  picker: PullRequestPickerState | null,
): SuggestionListStatus => {
  if (picker === null || picker.kind === "pending") return { ...NO_STATUS, visible: false };
  switch (picker.kind) {
    case "loading":
      return { ...NO_STATUS, isLoading: true };
    case "results":
      return {
        ...NO_STATUS,
        notice: picker.recentOnly ? PULL_REQUEST_PICKER_TEXT.recentOnly : null,
      };
    case "read_failed":
      return { ...NO_STATUS, error: picker.message, retry: picker.retry };
    case "provider_unavailable":
      return { ...NO_STATUS, error: `${picker.reason} ${REPOSITORY_SETTINGS_ELSEWHERE}` };
    case "setup_required":
      return {
        ...NO_STATUS,
        notice: `${PULL_REQUEST_PICKER_TEXT.setupRequired}. ${REPOSITORY_SETTINGS_ELSEWHERE}`,
      };
    case "no_match":
      return { ...NO_STATUS, notice: pullRequestPickerNoticeText(picker) };
  }
};

type Search<Result> = {
  query: string;
  results: Result[];
  error: string | null;
  pending: boolean;
};

/**
 * The results of a search for the query, sent a moment after the last key, so fast typing sends
 * one search. A null query or search sends none. A new query keeps the last results, marked as
 * pending, until its own results arrive.
 */
function useDebouncedSearch<Result>(
  query: string | null,
  search: ((query: string) => Promise<Result[]>) | null,
  failure: string,
): Search<Result> | null {
  const [state, setState] = useState<Search<Result> | null>(null);
  useEffect(() => {
    if (query === null || search === null) return;
    let active = true;
    const timer = setTimeout(() => {
      // The rows of the last search stay until the new results arrive, so the menu never jumps.
      setState((previous) => ({
        query,
        results: previous?.results ?? [],
        error: null,
        pending: true,
      }));
      search(query).then(
        (results) => {
          if (active) setState({ query, results, error: null, pending: false });
        },
        (cause: Error) => {
          if (active) {
            setState({
              query,
              results: [],
              error: `${failure} ${errorMessage(cause)}`,
              pending: false,
            });
          }
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [failure, query, search]);
  if (query === null || search === null || state === null) return null;
  // While the new query waits for its search, the last results show as pending.
  return state.query === query ? state : { ...state, query, error: null, pending: true };
}

/**
 * The suggestions for the trigger at the caret: slash commands, skills, or sessions, subagents,
 * and files. The file and session searches wait a moment after the last key, so fast typing
 * sends one search. The rows change only with the trigger and the catalogs, so a composer render
 * keeps the rows and their memoized views.
 */
export function useComposerSuggestions(
  trigger: ComposerTrigger | null,
  promptInput: SessionPromptInput,
  sessionMentionScope: SessionMentionScope | null,
): ComposerSuggestions {
  const { slashCommands, skills, subagents, searchFiles, support } = promptInput;
  const { fileMentionsUnavailableReason } = promptInput;
  const { supportsFileSearch, supportsSubagentReferences } = support;
  const referenceQuery = trigger?.kind === "reference" ? trigger.query : null;
  const current = useDebouncedSearch<AgentFileSearchResult>(
    supportsFileSearch ? referenceQuery : null,
    searchFiles,
    "Failed to search files.",
  );
  // A bare `@` proposes sessions from the current task or chat first, followed by subagents and files.
  const sessions = useSessionMentionResults(sessionMentionScope, referenceQuery);
  const models = useModelMentionResults(sessionMentionScope, referenceQuery);

  const commandCatalog = slashCommands.slashCommands;
  const skillCatalog = skills.skills;
  const subagentCatalog = subagents.subagents;
  const catalogRows = useMemo(
    () => catalogSuggestionItems(trigger, commandCatalog, skillCatalog),
    [commandCatalog, skillCatalog, trigger],
  );
  const isCatalogMenu = trigger?.kind === "slash" || trigger?.kind === "skill";
  const stableCatalogRows = useStableMenuRows(
    catalogRows,
    isCatalogMenu ? JSON.stringify([trigger.kind, trigger.query]) : null,
  );
  const referenceRows = useMemo(
    (): ComposerSuggestion[] =>
      referenceQuery === null
        ? []
        : referenceSuggestionItems(referenceQuery, {
            subagents: supportsSubagentReferences ? subagentCatalog : null,
            files: current?.results ?? [],
            sessions: sessions.entries,
            models: models.items,
          }),
    [
      current,
      models.items,
      referenceQuery,
      sessions.entries,
      subagentCatalog,
      supportsSubagentReferences,
    ],
  );
  // The limit comes last, so a late row never moves a shown row out of the list.
  const shownCatalogRows = useMemo(
    () => stableCatalogRows.slice(0, MAX_SUGGESTIONS),
    [stableCatalogRows],
  );
  const items = isCatalogMenu ? shownCatalogRows : referenceRows;

  if (!trigger || trigger.kind === "pull_request") return NONE;
  const status = triggerStatus(trigger, promptInput, { files: current, sessions, models });
  const filesNotice = trigger.kind === "reference" ? fileMentionsUnavailableReason : null;
  const emptyNotice = !items.length && !status.isLoading && !status.error ? models.notice : null;
  return {
    ...NONE,
    items,
    loadsLateRows: isCatalogMenu && slashCommands.isMcpPromptsLoading,
    notice: filesNotice ?? emptyNotice,
    ...status,
  };
}

/** Whether the rows of a trigger load, and why they failed. */
const triggerStatus = (
  trigger: ComposerTrigger,
  { slashCommands, skills, subagents, support }: SessionPromptInput,
  searches: {
    files: Search<AgentFileSearchResult> | null;
    sessions: SessionMentionResults;
    models: ModelMentionResults;
  },
): Pick<ComposerSuggestions, "isLoading" | "error" | "retry"> => {
  if (trigger.kind === "slash") {
    return {
      isLoading: slashCommands.isSlashCommandsLoading,
      error: slashCommands.slashCommandsError,
      retry: slashCommands.retrySlashCommands,
    };
  }
  if (trigger.kind === "skill") {
    return {
      isLoading: skills.isSkillsLoading,
      error: skills.skillsError,
      retry: skills.retrySkills,
    };
  }
  const { files, sessions } = searches;
  const filesPending = support.supportsFileSearch && (files === null || files.pending);
  return {
    isLoading:
      subagents.isSubagentsLoading ||
      filesPending ||
      sessions.isPending ||
      searches.models.isLoading,
    ...referenceFailure(files?.error ?? null, sessions.error, searches.models, subagents),
  };
};

/** Use the retry action of the source whose error the menu shows. */
const referenceFailure = (
  fileError: string | null,
  sessionError: string | null,
  models: ModelMentionResults,
  subagents: SessionPromptInput["subagents"],
): Pick<ComposerSuggestions, "error" | "retry"> => {
  const failure = referenceMenuError({
    files: fileError,
    sessions: sessionError,
    models: models.error,
    subagents: subagents.subagentsError,
  });
  if (failure === null) return { error: null, retry: null };
  return {
    error: failure.error,
    retry:
      failure.source === "subagents"
        ? subagents.retrySubagents
        : failure.source === "models"
          ? (models.retry ?? null)
          : null,
  };
};

/** All matching rows of the `/` and `$` triggers. */
const catalogSuggestionItems = (
  trigger: ComposerTrigger | null,
  commands: SessionPromptInput["slashCommands"]["slashCommands"],
  skills: SessionPromptInput["skills"]["skills"],
): ComposerSuggestion[] => {
  if (trigger?.kind === "slash") {
    return filterSlashCommands(commands, trigger.query).map((command) => ({
      kind: "slash_command",
      id: `command:${command.id}`,
      command,
    }));
  }
  if (trigger?.kind === "skill") {
    return filterSkills(skills, trigger.query).map((skill) => ({
      kind: "skill",
      id: `skill:${skill.id}`,
      skill,
    }));
  }
  return [];
};

/** The rows of the `@` trigger. */
const referenceSuggestionItems = (
  query: string,
  sources: {
    /** Null when the runtime has no subagent references. */
    subagents: SessionPromptInput["subagents"]["subagents"] | null;
    files: AgentFileSearchResult[];
    sessions: readonly SessionDirectoryEntry[];
    models: ModelMentionResults["items"];
  },
): ComposerSuggestion[] =>
  buildReferenceMenuItems({
    ...sources,
    subagents: sources.subagents ? filterSubagents(sources.subagents, query) : [],
    query,
  })
    .map(toReferenceSuggestion)
    .slice(0, MAX_SUGGESTIONS);

/** The `#` pull request picker of a trigger, or null for a trigger of another kind. */
export function usePullRequestSuggestions(
  trigger: ComposerTrigger | null,
  pullRequestSource: PullRequestPickerSource | null,
): ComposerSuggestions | null {
  const pullRequestTrigger = trigger?.kind === "pull_request" ? trigger : null;
  const picker = usePullRequestPicker(
    pullRequestTrigger ? pullRequestSource : null,
    pullRequestTrigger?.query ?? null,
  );
  // The rows keep their identity while the results stay, so the row views and the highlight stay.
  const results = picker?.kind === "results" ? picker.items : null;
  const items = useMemo(() => results?.map(toPullRequestSuggestion) ?? [], [results]);
  return pullRequestTrigger ? { ...pullRequestListStatus(picker), items } : null;
}
