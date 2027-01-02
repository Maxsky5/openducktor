import type { SessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";

/** What the editor of a chat can insert: the prompt input of the session, and the workspace links. */
export type ComposerCatalog = SessionPromptInput & {
  /** Where `#` finds pull requests. Every runtime can take them, because they go as text. */
  pullRequestSource: PullRequestPickerSource | null;
  /** Sources for `@` mentions. The host can offer session links and model catalogs independently. */
  sessionMentionScope: SessionMentionScope | null;
};

/** A catalog that offers nothing. A caller adds the sources that its editor has. */
export const EMPTY_COMPOSER_CATALOG: ComposerCatalog = {
  support: {
    supportsAttachments: false,
    runtimeSupportsSlashCommands: false,
    supportsFileSearch: false,
    supportsSkillReferences: false,
    supportsSubagentReferences: false,
  },
  goals: null,
  slashCommands: {
    supportsSlashCommands: false,
    slashCommands: [],
    slashCommandsError: null,
    isSlashCommandsLoading: false,
    isMcpPromptsLoading: false,
    retrySlashCommands: null,
  },
  skills: { skills: [], skillsError: null, isSkillsLoading: false, retrySkills: null },
  subagents: {
    subagents: [],
    subagentsError: null,
    isSubagentsLoading: false,
    retrySubagents: null,
  },
  refreshCatalogIfStale: () => {},
  fileMentionsUnavailableReason: null,
  searchFiles: async () => [],
  pullRequestSource: null,
  sessionMentionScope: null,
};
