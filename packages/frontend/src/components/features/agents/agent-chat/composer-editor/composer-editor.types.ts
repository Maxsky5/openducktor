import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { TerminalExcerpt } from "@openducktor/frontend-core/terminals/terminal-excerpt";
import type { HTMLAttributes, Ref } from "react";
import type { AgentChatComposerPromptRecall } from "../agent-chat-prompt-recall";
import type { ComposerCatalog } from "./composer-catalog";

/** The interface of `ComposerEditor`. Other modules use only these types and the catalog. */

/** Enter is the primary key. Command+Enter, or Control+Enter off macOS, is the alternate key. */
export type ComposerSubmitKey = "primary" | "alternate";

export type ComposerEditorHandle = {
  /** Gives the editor the focus, with the caret at its last place. Returns false when it cannot. */
  focus: () => boolean;
  /** Tells if the editor or a control in it has the focus. */
  hasFocus: () => boolean;
  /** Inserts a terminal excerpt at the caret, as one undo step. Returns false when it cannot. */
  insert: (excerpt: TerminalExcerpt) => boolean;
};

export type ComposerEditorProps = {
  ref?: Ref<ComposerEditorHandle> | undefined;
  /** Names the draft. Another key starts a new undo history, so a draft never returns in another one. */
  draftKey: string;
  /**
   * The text and the chips to show. Give back the `segments` array of `onDraftChange` as it is, also
   * when the files of the draft change. Another array counts as a change from outside the editor: it
   * replaces the text and keeps the caret in it. An empty draft from outside, as after a send, also
   * starts a new undo history.
   */
  draft: AgentChatComposerDraft;
  /** Runs on each edit, before the parent renders. */
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  /** A form field uses Enter for a line break and leaves the submission to the form. */
  onSubmit: ((key: ComposerSubmitKey) => void) | null;
  onAddFiles: (files: File[]) => void;
  catalog: ComposerCatalog;
  placeholder: string;
  disabled: boolean;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
  /** The predicted next prompt that shows in place of the placeholder. Only session composers have it. */
  prediction?: ComposerPredictionModel | null | undefined;
  /** Shows the menus over the page, for a field in a scroll area, which would cut them. */
  floatsMenus?: boolean;
  /** How the editor shows as a field of the page around it. */
  field?: ComposerEditorField | undefined;
};

type ComposerEditorField = Pick<
  HTMLAttributes<HTMLElement>,
  "id" | "title" | "className" | "aria-label" | "aria-invalid" | "aria-describedby"
> & {
  /** The font size of the text and of the placeholder. */
  textClassName?: string;
};
