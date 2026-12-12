import { mayHoldSessionLink } from "@openducktor/contracts";
import type { SessionChipDisplays } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import {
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
  "resolvePastedText" | "chipDisplays" | "openSession" | "reportLinkCheckFailure"
>;

export type { ComposerCaret } from "./composer-text";

/**
 * A caret that the input must take, after an edit that changed its text. Each request is a new
 * object, so a request for the same position moves the caret again.
 */
export type ComposerSelectionRequest = { position: number };

/**
 * Edits a composer draft through one native input. The input shows the draft text with each chip
 * as styled text. A chip insert or removal only changes the text of the input, so the input keeps
 * the focus and the keyboard stays open.
 */
export function useComposerDraftEditor({
  draft,
  commitDraft,
  sessionMentions = null,
}: {
  draft: AgentChatComposerDraft;
  commitDraft: (draft: AgentChatComposerDraft) => void;
  /**
   * The session chips and the paste conversion of the composer, or null without session mentions.
   * The mobile input has no paste event, so each inserted text goes through the conversion.
   */
  sessionMentions?: ComposerEditorSessionMentions | null;
}) {
  // A session chip shows the current name of its session, so a rename shows in the draft too. The
  // draft keeps the title that it holds; only the layout of the input uses the displays.
  const displays = sessionMentions?.chipDisplays ?? NO_DISPLAYS;
  const displaysRef = useRef(displays);
  const layoutOf = useCallback(
    (next: AgentChatComposerDraft) => layoutComposerDraft(next, displaysRef.current),
    [],
  );
  const draftRef = useRef(draft);
  // The last draft that this editor wrote. Any other draft came from outside the field.
  const committedRef = useRef(draft);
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
    if (draft === committedRef.current) {
      // Only a session name changed. The caret keeps its place in its text run.
      if (displays === previousDisplays || !focusedRef.current || selectionRef.current === null) {
        return;
      }
      const caretBefore = caretInLayout(
        layoutComposerDraft(draft, previousDisplays),
        selectionRef.current,
      );
      if (caretBefore) request(positionInLayout(layoutComposerDraft(draft, displays), caretBefore));
      return;
    }
    // A send cleared the draft, a failed send restored it, or the draft loaded from storage. A
    // focused input keeps the focus with the caret at the end.
    committedRef.current = draft;
    if (focusedRef.current) request(layoutComposerDraft(draft, displays).text.length);
    else {
      selectionRef.current = null;
      setSelection(null);
    }
  }, [displays, draft, request]);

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

  /** Applies a change of the input text. A change that touches a chip removes the whole chip. */
  const changeText = useCallback(
    (text: string): void => {
      const result = applyComposerTextChange(draftRef.current, text, displaysRef.current);
      commit(result.draft);
      if (result.text === text) place(result.caret);
      else request(result.caret);
      convertInsertedLinks(result);
    },
    [commit, convertInsertedLinks, place, request],
  );

  /**
   * Records a selection of the input. A caret that a tap puts inside a chip moves to the end of
   * the chip, as a desktop chip takes no caret. A text change and its selection change can come in
   * either order, so the check waits one frame for both.
   */
  const select = useCallback(
    (start: number, end: number): void => {
      place(end);
      if (start !== end) return;
      if (snapFrameRef.current !== null) cancelAnimationFrame(snapFrameRef.current);
      snapFrameRef.current = requestAnimationFrame(() => {
        snapFrameRef.current = null;
        if (selectionRef.current !== end) return;
        const chip = chipAtPosition(layoutOf(draftRef.current), end);
        if (chip) {
          if (chip.chip === "terminal_excerpt") {
            const segment = draftRef.current.segments.find(
              (entry) => entry.kind === "terminal_excerpt" && entry.id === chip.segmentId,
            );
            if (segment?.kind === "terminal_excerpt") {
              setInspectedExcerpt(segment.excerpt);
            }
          }
          if (chip.chip === "session_task" || chip.chip === "session_chat") {
            const segment = draftRef.current.segments.find(
              (entry) => entry.kind === "session_mention" && entry.id === chip.segmentId,
            );
            if (segment?.kind === "session_mention") sessionMentions?.openSession(segment.session);
          }
          request(chip.end);
        }
      });
    },
    [layoutOf, place, request, sessionMentions],
  );

  /** Applies an edit that adds or removes a chip, then puts the caret where the edit names. */
  const applyStructuralEdit = useCallback(
    (edit: AgentChatComposerDraftEdit): boolean => {
      const result = applyComposerDraftEdit(draftRef.current, edit);
      if (!result) return false;
      commit(result.draft);
      const target = result.focusTarget;
      if (target) request(positionInLayout(layoutOf(result.draft), target));
      return true;
    },
    [commit, layoutOf, request],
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
    applyStructuralEdit,
    addAttachments,
    removeAttachment,
    inspectedExcerpt,
    closeInspectedExcerpt,
  };
}
