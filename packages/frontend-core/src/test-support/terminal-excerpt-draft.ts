import {
  type AgentChatComposerDraft,
  insertTerminalExcerptInDraft,
} from "../drafts/agent-chat-composer-draft";
import type { TerminalExcerpt } from "../terminals/terminal-excerpt";

/** The draft with the excerpt at its end, or the same draft when the excerpt is not valid. */
export const appendTerminalExcerptToDraft = (
  draft: AgentChatComposerDraft,
  excerpt: TerminalExcerpt,
  id?: string,
): AgentChatComposerDraft => insertTerminalExcerptInDraft(draft, excerpt, null, id)?.draft ?? draft;
