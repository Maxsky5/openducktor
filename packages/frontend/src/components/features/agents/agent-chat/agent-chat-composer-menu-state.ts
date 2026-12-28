import type { ModelMentionResults } from "@openducktor/frontend-core/sessions/composer/model-mentions";

type ComposerMenuClosers = {
  closeSlashMenu: () => void;
  closeReferenceMenu: () => void;
  closeSkillMenu: () => void;
  closePullRequestMenu: () => void;
};

type ReferenceMenuVisibilityState = {
  itemCount: number;
  modelResults: ModelMentionResults | undefined;
  sessionSearchError: string | null;
  fileSearchError: string | null;
  isFileSearchPending: boolean;
  isFileSearchLoading: boolean;
  subagentsError: string | null;
  isSubagentsLoading: boolean;
};

type ReferenceMenuVisibility = {
  hasResults: boolean;
  showSubagentsLoading: boolean;
  showFileSearchLoading: boolean;
  showEmptyState: boolean;
  shouldRenderMenu: boolean;
};

export const getComposerPopupOptionId = (listboxId: string, index: number): string => {
  return `${listboxId}-option-${index}`;
};

/** What a menu of catalog rows reads now, for its header. */
export const catalogLoadingText = (
  isMcpPromptsLoading: boolean,
  isLoading: boolean,
  rows: "slash commands" | "skills",
): string | null => {
  if (isMcpPromptsLoading) return "Loading MCP prompts";
  return isLoading ? `Loading ${rows}` : null;
};

export const resolveAgentChatComposerReferenceMenuVisibility = ({
  itemCount,
  modelResults,
  sessionSearchError,
  fileSearchError,
  isFileSearchPending,
  isFileSearchLoading,
  subagentsError,
  isSubagentsLoading,
}: ReferenceMenuVisibilityState): ReferenceMenuVisibility => {
  const hasResults = itemCount > 0;
  const showSubagentsLoading = isSubagentsLoading && !hasResults;
  const showFileSearchLoading = isFileSearchLoading && !hasResults;
  const feedback = Boolean(
    showFileSearchLoading ||
    showSubagentsLoading ||
    fileSearchError ||
    subagentsError ||
    sessionSearchError ||
    modelResults?.isLoading ||
    modelResults?.error,
  );
  const showEmptyState = !hasResults && !feedback && !isFileSearchPending;
  const shouldRenderMenu = hasResults || feedback || showEmptyState;

  return {
    hasResults,
    showSubagentsLoading,
    showFileSearchLoading,
    showEmptyState,
    shouldRenderMenu,
  };
};

export function closeComposerAutocompleteMenus({
  closeSlashMenu,
  closeReferenceMenu,
  closeSkillMenu,
  closePullRequestMenu,
}: ComposerMenuClosers): void {
  closeSlashMenu();
  closeReferenceMenu();
  closeSkillMenu();
  closePullRequestMenu();
}
