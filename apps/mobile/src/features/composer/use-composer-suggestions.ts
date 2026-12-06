import type { PullRequestSearchItem } from "@openducktor/contracts";
import type { AgentFileSearchResult } from "@openducktor/core";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  buildReferenceMenuItems,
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
import { useEffect, useMemo, useState } from "react";
import { REPOSITORY_SETTINGS_ELSEWHERE } from "@/features/repository-settings-elsewhere";
import {
  type ComposerSuggestion,
  type ComposerTrigger,
  toReferenceSuggestion,
} from "./composer-segments";

/** The rows that the suggestion list shows at most. Typing narrows a long catalog. */
const MAX_SUGGESTIONS = 30;
const FILE_SEARCH_DEBOUNCE_MS = 150;

export type ComposerSuggestions = {
  items: ComposerSuggestion[];
  /** True while the file search for the `@` query runs. */
  isLoading: boolean;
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
  error: null,
  retry: null,
  notice: null,
  visible: true,
};

const NONE: ComposerSuggestions = { ...NO_STATUS, items: [] };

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
    case "host_outdated":
      return { ...NO_STATUS, notice: pullRequestPickerNoticeText(picker) };
  }
};

type FileSearch = {
  query: string;
  results: AgentFileSearchResult[];
  error: string | null;
  pending: boolean;
};

/**
 * The suggestions for the trigger at the caret: slash commands, skills, or subagents and files.
 * The file search waits a moment after the last key, so fast typing sends one search. The rows
 * change only with the trigger and the catalogs, so a composer render keeps the rows and their
 * memoized views.
 */
export function useComposerSuggestions(
  trigger: ComposerTrigger | null,
  promptInput: SessionPromptInput,
): ComposerSuggestions {
  const { slashCommands, skills, subagents, searchFiles, support } = promptInput;
  const { supportsFileSearch, supportsSubagentReferences } = support;
  const fileQuery = trigger?.kind === "reference" && supportsFileSearch ? trigger.query : null;
  const [fileSearch, setFileSearch] = useState<FileSearch | null>(null);

  useEffect(() => {
    if (fileQuery === null) return;
    let active = true;
    const timer = setTimeout(() => {
      setFileSearch({ query: fileQuery, results: [], error: null, pending: true });
      searchFiles(fileQuery).then(
        (results) => {
          if (active) setFileSearch({ query: fileQuery, results, error: null, pending: false });
        },
        (cause: Error) => {
          if (active) {
            setFileSearch({
              query: fileQuery,
              results: [],
              error: `Failed to search files. ${errorMessage(cause)}`,
              pending: false,
            });
          }
        },
      );
    }, FILE_SEARCH_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [fileQuery, searchFiles]);

  const commandCatalog = slashCommands.slashCommands;
  const skillCatalog = skills.skills;
  const subagentCatalog = subagents.subagents;
  const current =
    trigger?.kind === "reference" && fileSearch?.query === trigger.query ? fileSearch : null;
  const items = useMemo((): ComposerSuggestion[] => {
    if (!trigger || trigger.kind === "pull_request") return [];
    if (trigger.kind === "slash") {
      return filterSlashCommands(commandCatalog, trigger.query)
        .slice(0, MAX_SUGGESTIONS)
        .map((command) => ({ kind: "slash_command", id: `command:${command.id}`, command }));
    }
    if (trigger.kind === "skill") {
      return filterSkills(skillCatalog, trigger.query)
        .slice(0, MAX_SUGGESTIONS)
        .map((skill) => ({ kind: "skill", id: `skill:${skill.id}`, skill }));
    }
    const subagentMatches = supportsSubagentReferences
      ? filterSubagents(subagentCatalog, trigger.query)
      : [];
    return buildReferenceMenuItems(subagentMatches, current?.results ?? [], trigger.query)
      .slice(0, MAX_SUGGESTIONS)
      .map(toReferenceSuggestion);
  }, [commandCatalog, current, skillCatalog, subagentCatalog, supportsSubagentReferences, trigger]);

  if (!trigger || trigger.kind === "pull_request") return NONE;
  if (trigger.kind === "slash") {
    return {
      ...NONE,
      items,
      isLoading: slashCommands.isSlashCommandsLoading,
      error: slashCommands.slashCommandsError,
      retry: slashCommands.retrySlashCommands,
    };
  }
  if (trigger.kind === "skill") {
    return {
      ...NONE,
      items,
      isLoading: skills.isSkillsLoading,
      error: skills.skillsError,
      retry: skills.retrySkills,
    };
  }
  return {
    ...NONE,
    items,
    isLoading:
      subagents.isSubagentsLoading || (supportsFileSearch && (current === null || current.pending)),
    error: current?.error ?? subagents.subagentsError,
    retry: current?.error ? null : subagents.retrySubagents,
  };
}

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
