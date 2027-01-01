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
