import { mayHoldSessionLink } from "@openducktor/contracts";
import type { SessionChipDisplays } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import {
  acceptedPredictionDraft,
  type AgentChatComposerAttachment,
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEdit,
  appendAttachmentsToDraft,
  applyComposerDraftEdit,
  removeAttachmentFromDraft,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  applyComposerTextChange,
  type ComposerCaret,
  caretInLayout,
  chipAtPosition,
  insertAtCaret,
  insertionAt,
  layoutComposerDraft,
  type ComposerTextChange,
  positionInLayout,
} from "./composer-text";
import { convertPastedSessionLinks } from "@openducktor/frontend-core/drafts/session-link-paste";
import type { SessionMentions } from "./use-session-mentions";

const NO_DISPLAYS: SessionChipDisplays = {};

/** What the editor does with session chips and pasted session links. */
export type ComposerEditorSessionMentions = Pick<
  SessionMentions,
  "resolvePastedText" | "chipDisplays" | "openSession" | "showModel" | "reportLinkCheckFailure"
>;

export type { ComposerCaret } from "./composer-text";

/**
 * A caret that the input must take, after an edit that changed its text. Each request is a new
 * object, so a request for the same position moves the caret again. `focus` also focuses the
 * input first, for an edit that a control outside the input started.
 */
export type ComposerSelectionRequest = { position: number; focus?: true };

/**
 * Edits a composer draft through one native input. The input shows the draft text with each chip
 * as styled text. A chip insert or removal only changes the text of the input, so the input keeps
 * the focus and the keyboard stays open.
 */
export function useComposerDraftEditor({
  draft,
  commitDraft,
  sessionMentions = null,
  fontScale,
  prediction = null,
}: {
  draft: AgentChatComposerDraft;
  fontScale: number;
  commitDraft: (draft: AgentChatComposerDraft) => void;
  /**
   * The session chips and the paste conversion of the composer, or null without session mentions.
   * The mobile input has no paste event, so each inserted text goes through the conversion.
   */
  sessionMentions?: ComposerEditorSessionMentions | null;
  /**
   * The predicted next prompt that the empty composer offers, or null. A space typed into the
   * empty draft inserts it.
   */
  prediction?: Pick<ComposerPredictionModel, "text"> | null;
}) {
  // A session chip shows the current name of its session, so a rename shows in the draft too. The
  // draft keeps the title that it holds; only the layout of the input uses the displays.
  const sessions = sessionMentions?.chipDisplays ?? NO_DISPLAYS;
  const displays = useMemo(() => ({ sessions, fontScale }), [sessions, fontScale]);
  const displaysRef = useRef(displays);
  const layoutOf = useCallback(
    (next: AgentChatComposerDraft) => layoutComposerDraft(next, displaysRef.current),
    [],
  );
  const draftRef = useRef(draft);
  const predictionRef = useRef(prediction);
  // The last draft that this editor wrote. Any other draft came from outside the field.
  const committedRef = useRef(draft);
  const focusAfterEdit = useRef<ComposerCaret | null>(null);
  const layout = useMemo(() => layoutComposerDraft(draft, displays), [displays, draft]);
  // The caret position in the input text, while the input has focus.
  const [selection, setSelection] = useState<number | null>(null);
  const [selectionRequest, setSelectionRequest] = useState<ComposerSelectionRequest | null>(null);
  const [inspectedExcerpt, setInspectedExcerpt] = useState<TerminalExcerpt | null>(null);
  const closeInspectedExcerpt = useCallback(() => setInspectedExcerpt(null), []);
  const focusedRef = useRef(false);
  // The latest caret, so a deferred check reads the caret after both events of one edit.
  const selectionRef = useRef<number | null>(null);
  const snapFrameRef = useRef<number | null>(null);
  const place = useCallback((position: number) => {
    selectionRef.current = position;
    setSelection(position);
  }, []);
  const request = useCallback(
    (position: number) => {
      place(position);
      setSelectionRequest({ position });
    },
    [place],
  );
  useEffect(
    () => () => {
      if (snapFrameRef.current !== null) cancelAnimationFrame(snapFrameRef.current);
    },
    [],
  );
  useLayoutEffect(() => {
    const previousDisplays = displaysRef.current;
    displaysRef.current = displays;
    draftRef.current = draft;
    const target = focusAfterEdit.current;
    focusAfterEdit.current = null;
    if (draft === committedRef.current) {
      // A new mention can get its catalog name on this render. Its ID can have a different length.
      if (target) {
        request(positionInLayout(layout, target));
        return;
      }
      if (displays === previousDisplays || !focusedRef.current || selectionRef.current === null) {
        return;
      }
      const previous = layoutComposerDraft(draft, previousDisplays);
      const caretBefore = caretInLayout(previous, selectionRef.current);
      if (!caretBefore) return;
      const position = positionInLayout(layout, caretBefore);
      // Native inputs keep the distance from the end. Only a change after the caret
      // needs correction, once the new text is on screen.
      const fromEnd = previous.text.length - selectionRef.current;
      place(position);
      if (fromEnd === layout.text.length - position) return;
      const frame = requestAnimationFrame(() => request(position));
      return () => cancelAnimationFrame(frame);
    }
    // A send cleared the draft, a failed send restored it, or the draft loaded from storage. A
    // focused input keeps the focus with the caret at the end.
    committedRef.current = draft;
    if (focusedRef.current) request(layout.text.length);
    else {
      selectionRef.current = null;
      setSelection(null);
    }
  }, [displays, draft, layout, place, request]);
  useLayoutEffect(() => {
    predictionRef.current = prediction;
  }, [prediction]);

  /** Records the focus of the field, so a draft from outside keeps it. */
  const noteFocus = useCallback((focused: boolean): void => {
    focusedRef.current = focused;
  }, []);

  const commit = useCallback(
    (next: AgentChatComposerDraft): void => {
      draftRef.current = next;
      committedRef.current = next;
      commitDraft(next);
    },
    [commitDraft],
  );

  /**
   * Turns the session links of inserted text into chips once the host confirms them. The text
   * stays as typed until then.
   */
  const convertInsertedLinks = useCallback(
    (change: ComposerTextChange): void => {
      const resolve = sessionMentions?.resolvePastedText ?? null;
      // Typing runs this on each key, so text without a session link skips the layout below.
      if (resolve === null || change.inserted.length === 0 || !mayHoldSessionLink(change.text)) {
        return;
      }
      const caretAtPaste = caretInLayout(layoutOf(change.draft), change.caret);
      if (caretAtPaste === null) return;
      void convertPastedSessionLinks({
        text: change.inserted,
        draftAtPaste: change.draft,
        caretAtPaste,
        resolve,
        readCurrent: () => {
          const current = draftRef.current;
          const position = selectionRef.current;
          return {
            draft: current,
            caret: position === null ? null : caretInLayout(layoutOf(current), position),
          };
        },
      }).then((result) => {
        if (!result) return;
        commit(result.draft);
        if (focusedRef.current && result.focusTarget) {
          request(positionInLayout(layoutOf(result.draft), result.focusTarget));
        }
      }, sessionMentions?.reportLinkCheckFailure);
    },
    [commit, layoutOf, request, sessionMentions],
  );

  /**
   * Inserts the prediction with the caret at its end. A draft that already holds content stays
   * as it is. `focus` focuses the input too, for the hint control outside the input.
   */
  const acceptPrediction = useCallback(
    (options?: { focus?: true }): boolean => {
      const offered = predictionRef.current;
      if (offered === null) return false;
      const next = acceptedPredictionDraft(draftRef.current, offered.text);
      if (!next) return false;
      commit(next);
      const position = layoutOf(next).text.length;
      place(position);
      setSelectionRequest(options?.focus ? { position, focus: true } : { position });
      return true;
    },
    [commit, layoutOf, place],
  );

  // Until the native field replaces a deleted pill, key repeat can keep shortening its label.
  const removal = useRef<{ change: ComposerTextChange; native: string } | null>(null);
  // The native field drops a text update that is older than its last key. A key right after a
  // chip edit then edits the text from before the edit, and the field keeps that text and its
  // caret until it takes the draft again. `echo` is true after such a key, until the field reports
  // its caret in that text.
  const staleField = useRef<{
    draft: AgentChatComposerDraft;
    native: string;
    nativeCaret: number;
    caret: ComposerCaret;
    echo: boolean;
  } | null>(null);
  const changeText = useCallback(
    (text: string): void => {
      const stale = staleField.current;
      staleField.current = null;
      const typed =
        stale?.draft === draftRef.current
          ? insertionAt(stale.native, text, stale.nativeCaret)
          : null;
      if (stale && typed !== null) {
        // Type the keys at the caret of the draft, as if the field showed it. The render of the
        // draft puts the caret after them, also when the render of the edit has not run yet.
        const next = insertAtCaret(stale.draft, stale.caret, typed);
        const caret = {
          segmentId: stale.caret.segmentId,
          offset: stale.caret.offset + typed.length,
        };
        const layout = layoutOf(next);
        focusAfterEdit.current = caret;
        commit(next);
        staleField.current = {
          draft: next,
          native: text,
          nativeCaret: stale.nativeCaret + typed.length,
          caret,
          echo: true,
        };
        convertInsertedLinks({
          draft: next,
          text: layout.text,
          caret: positionInLayout(layout, caret),
          inserted: typed,
        });
        return;
      }
      // This edit places the caret, so a render of an earlier edit must not move it.
      focusAfterEdit.current = null;
      const pending = removal.current;
      if (pending?.change.draft === draftRef.current) {
        const { text: corrected, caret } = pending.change;
        const suffix = corrected.slice(caret);
        if (
          text.length > corrected.length &&
          text.endsWith(suffix) &&
          pending.native.startsWith(text.slice(0, text.length - suffix.length))
        ) {
          request(caret);
          return;
        }
      }
      // A single space typed into an empty draft accepts the prediction. Other text edits as usual.
      if (text === " " && acceptPrediction()) return;
      const result = applyComposerTextChange(draftRef.current, text, displaysRef.current);
      removal.current =
        !result.inserted && result.text.length < text.length
          ? { change: result, native: text }
          : null;
      commit(result.draft);
      if (result.text === text) place(result.caret);
      else request(result.caret);
      convertInsertedLinks(result);
    },
    [acceptPrediction, commit, convertInsertedLinks, layoutOf, place, request],
  );

  /**
   * Records a selection of the input. A caret that a tap puts inside a chip moves to the end of
   * the chip, as a desktop chip takes no caret. A text change and its selection change can come in
   * either order, so the check waits one frame for both.
   */
  const select = useCallback(
    (start: number, end: number): void => {
      const stale = staleField.current;
      if (
        stale?.echo &&
        stale.draft === draftRef.current &&
        start === stale.nativeCaret &&
        end === start
      ) {
        // The caret of the text from before a chip edit, not of the draft.
        staleField.current = { ...stale, echo: false };
        return;
      }
      staleField.current = null;
      place(end);
      if (start !== end) return;
      if (snapFrameRef.current !== null) cancelAnimationFrame(snapFrameRef.current);
      snapFrameRef.current = requestAnimationFrame(() => {
        snapFrameRef.current = null;
        if (selectionRef.current !== end) return;
        const chip = chipAtPosition(layoutOf(draftRef.current), end);
        if (!chip) return;
        const segment = draftRef.current.segments.find((entry) => entry.id === chip.segmentId);
        if (segment?.kind === "terminal_excerpt") setInspectedExcerpt(segment.excerpt);
        if (segment?.kind === "session_mention") sessionMentions?.openSession?.(segment.session);
        if (segment?.kind === "model_mention")
          sessionMentions?.showModel(segment.target, chip.unavailable);
        request(chip.end);
      });
    },
    [layoutOf, place, request, sessionMentions],
  );

  /** Applies an edit that adds or removes a chip, then puts the caret where the edit names. */
  const applyStructuralEdit = useCallback(
    (edit: AgentChatComposerDraftEdit): boolean => {
      const result = applyComposerDraftEdit(draftRef.current, edit);
      if (!result) return false;
      const nativeCaret = selectionRef.current;
      const native = layoutOf(draftRef.current).text;
      // A key after an edit that only adds text, such as a new line, also adds text to the text
      // from before the edit, so only an edit that removes text can tell the two apart.
      staleField.current =
        result.focusTarget &&
        nativeCaret !== null &&
        insertionAt(native, layoutOf(result.draft).text, nativeCaret) === null
          ? { draft: result.draft, native, nativeCaret, caret: result.focusTarget, echo: false }
          : null;
      focusAfterEdit.current = result.focusTarget;
      commit(result.draft);
      return true;
    },
    [commit, layoutOf],
  );

  const addAttachments = useCallback(
    (attachments: AgentChatComposerAttachment[]): void => {
      if (attachments.length > 0) commit(appendAttachmentsToDraft(draftRef.current, attachments));
    },
    [commit],
  );

  const removeAttachment = useCallback(
    (attachmentId: string): void => {
      commit(removeAttachmentFromDraft(draftRef.current, attachmentId));
    },
    [commit],
  );

  /** The caret in a text run of the draft, for the `/`, `@`, and `$` triggers. */
  const caret = useMemo<ComposerCaret | null>(
    () => (selection === null ? null : caretInLayout(layout, selection)),
    [layout, selection],
  );

  return {
    draftRef,
    layout,
    caret,
    select,
    selectionRequest,
    noteFocus,
    changeText,
    acceptPrediction,
    applyStructuralEdit,
    addAttachments,
    removeAttachment,
    inspectedExcerpt,
    closeInspectedExcerpt,
  };
}
