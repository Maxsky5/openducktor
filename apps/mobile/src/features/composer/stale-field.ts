import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { ComposerCaret } from "./composer-text";

/**
 * The text that the native field shows after a chip edit, until it takes the draft. The field
 * drops a text update that is older than its last key, so a key right after the edit edits the
 * text from before it. The field then keeps that text and its caret.
 */
export type StaleField = {
  /** The draft that the field does not show yet. */
  draft: AgentChatComposerDraft;
  /** The text and caret of the field. */
  native: string;
  nativeCaret: number;
  /** The caret in the draft that matches the caret of the field. */
  caret: ComposerCaret;
  /** True after a key, until the field reports its caret in the stale text. */
  echo: boolean;
};

/** The text that `next` inserts into `text` at `position`, or null for another change. */
const insertionAt = (text: string, next: string, position: number): string | null => {
  const length = next.length - text.length;
  if (length <= 0) return null;
  if (!next.startsWith(text.slice(0, position)) || !next.endsWith(text.slice(position))) {
    return null;
  }
  return next.slice(position, position + length);
};

/**
 * The stale field after an edit, or null. A key after an edit that only adds text, such as a new
 * line, also adds text to the text from before the edit, so only an edit that removes text can
 * tell the two apart.
 */
export const staleFieldAfterEdit = (edit: {
  native: string;
  nativeCaret: number | null;
  edited: string;
  draft: AgentChatComposerDraft;
  caret: ComposerCaret | null;
}): StaleField | null =>
  edit.caret &&
  edit.nativeCaret !== null &&
  insertionAt(edit.native, edit.edited, edit.nativeCaret) === null
    ? {
        draft: edit.draft,
        native: edit.native,
        nativeCaret: edit.nativeCaret,
        caret: edit.caret,
        echo: false,
      }
    : null;

/**
 * The stale field after the native field sends `text`, with the keys typed at the caret of its
 * draft, or null when `text` is not keys typed into the stale text.
 */
export const typeIntoStaleField = (
  stale: StaleField,
  current: AgentChatComposerDraft,
  text: string,
): { field: StaleField; typed: string } | null => {
  const typed = stale.draft === current ? insertionAt(stale.native, text, stale.nativeCaret) : null;
  if (typed === null) return null;
  const { segmentId, offset } = stale.caret;
  const draft = {
    ...stale.draft,
    segments: stale.draft.segments.map((segment) =>
      segment.kind === "text" && segment.id === segmentId
        ? { ...segment, text: segment.text.slice(0, offset) + typed + segment.text.slice(offset) }
        : segment,
    ),
  };
  return {
    field: {
      draft,
      native: text,
      nativeCaret: stale.nativeCaret + typed.length,
      caret: { segmentId, offset: offset + typed.length },
      echo: true,
    },
    typed,
  };
};

/** True for the caret that the native field reports after a key in its stale text. */
export const isStaleEcho = (
  stale: StaleField,
  current: AgentChatComposerDraft,
  start: number,
  end: number,
): boolean => stale.echo && stale.draft === current && start === stale.nativeCaret && end === start;
