import {
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEditResult,
  type AgentChatComposerFocusTarget,
  type AgentChatComposerSegment,
  isComposerDraftEmpty,
  normalizeComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState, Selection, type Transaction } from "@tiptap/pm/state";
import { useLayoutEffect, useRef } from "react";
import { useStableCallback } from "@/lib/use-stable-callback";
import {
  caretToPosition,
  dispatchUndoStep,
  documentToSegments,
  positionToCaret,
  replaceDocument,
  segmentsToDocument,
  selectPosition,
} from "./composer-document";
import type { ComposerMenuController } from "./use-composer-menu";

/** The draft of a transaction that shows a known draft, such as a picked menu row. */
const SHOWN_DRAFT = "composerShownDraft";
/** Marks a transaction that follows a draft change from outside the editor. */
const FROM_OUTSIDE = "composerFromOutside";

type ShownState = {
  /** Null before the first draft. */
  draftKey: string | null;
  draft: AgentChatComposerDraft;
  /**
   * The segments that came from the editor or already went in it. The parent gives them back later,
   * sometimes after a newer edit, so they never change the document again.
   */
  echoes: WeakSet<AgentChatComposerSegment[]>;
};

/** What the document shows now. It is ahead of the `draft` prop until the parent renders. */
export type ShownDraft = {
  read: () => AgentChatComposerDraft;
  readKey: () => string | null;
  readCaret: () => AgentChatComposerFocusTarget | null;
  /** Shows the result of a draft edit as one undo step. Without a caret, it goes to the end. */
  show: (result: AgentChatComposerDraftEditResult) => void;
};

/**
 * Keeps the document and the draft of the parent the same. An edit goes out as a new draft, and a
 * draft that did not come from the editor goes in the document before the browser paints.
 */
export const useShownDraft = ({
  editor,
  draftKey,
  draft,
  onDraftChange,
  menus,
}: {
  editor: Editor;
  draftKey: string;
  draft: AgentChatComposerDraft;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  menus: ComposerMenuController;
}): ShownDraft => {
  const shownRef = useRef<ShownState>({ draftKey: null, draft, echoes: new WeakSet() });

  const readCaret = (): AgentChatComposerFocusTarget | null => {
    const { doc, selection } = editor.state;
    return positionToCaret(doc, shownRef.current.draft.segments, selection.head);
  };

  const handleTransaction = useStableCallback(
    ({ transaction }: { transaction: Transaction }): void => {
      if (transaction.getMeta(FROM_OUTSIDE)) {
        // An open menu follows its text, which can now be in another segment of the draft.
        if (menus.menu) menus.sync(shownRef.current.draft, readCaret());
        return;
      }
      const shownDraft: AgentChatComposerDraft | undefined = transaction.getMeta(SHOWN_DRAFT);
      if (transaction.docChanged || shownDraft) {
        const { draft: previous, echoes } = shownRef.current;
        const next = shownDraft ?? {
          ...previous,
          segments: documentToSegments(editor.state.doc, previous.segments),
        };
        shownRef.current.draft = next;
        echoes.add(next.segments);
        onDraftChange(next);
      }
      if (shownDraft) menus.close();
      else if (transaction.docChanged || transaction.selectionSet)
        menus.sync(shownRef.current.draft, readCaret());
    },
  );
  useLayoutEffect(() => {
    editor.on("transaction", handleTransaction);
    return () => void editor.off("transaction", handleTransaction);
  }, [editor, handleTransaction]);

  useLayoutEffect(() => {
    const shown = shownRef.current;
    const { view } = editor;
    const isNewDraft = shown.draftKey !== draftKey;
    if (!isNewDraft && shown.echoes.has(draft.segments)) {
      // The files of a draft change outside the editor, and its segments stay.
      const { segments } = shown.draft;
      shown.draft = segments === draft.segments ? draft : { ...draft, segments };
      return;
    }
    const next = normalizeComposerDraft(draft);
    shownRef.current = { draftKey, draft: next, echoes: new WeakSet([draft.segments]) };
    const document = segmentsToDocument(view.state.schema, next.segments);
    const isSameDocument = document.eq(view.state.doc);
    if (isNewDraft || isComposerDraftEmpty(next)) {
      // Another draft, and the empty draft after a send, start without an undo history. A message
      // can have only files or review comments, so the text can be empty before the send.
      menus.close();
      view.updateState(
        EditorState.create({
          doc: document,
          plugins: view.state.plugins,
          // The text of a started session stays in the editor, so its caret stays too.
          selection: isSameDocument
            ? Selection.fromJSON(document, view.state.selection.toJSON())
            : Selection.atEnd(document),
        }),
      );
    } else if (!isSameDocument) {
      view.dispatch(
        closeHistory(replaceDocument(view.state, document)).setMeta(FROM_OUTSIDE, true),
      );
    }
  });

  return {
    read: () => shownRef.current.draft,
    readKey: () => shownRef.current.draftKey,
    readCaret,
    show: ({ draft: next, focusTarget }) => {
      const { view } = editor;
      const transaction = replaceDocument(
        view.state,
        segmentsToDocument(view.state.schema, next.segments),
      );
      selectPosition(transaction, caretToPosition(next.segments, focusTarget));
      dispatchUndoStep(view, transaction.setMeta(SHOWN_DRAFT, next));
    },
  };
};
