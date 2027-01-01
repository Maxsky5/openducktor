import {
  acceptedPredictionDraft,
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEditResult,
  type AgentChatComposerFocusTarget,
  type AgentChatComposerSegment,
  applyComposerDraftEdit,
  insertTerminalExcerptInDraft,
  isComposerDraftEmpty,
  normalizeComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import {
  convertPastedSessionLinks,
  SESSION_LINK_CHECK_FAILED_TITLE,
  sessionLinkCheckFailedDescription,
} from "@openducktor/frontend-core/drafts/session-link-paste";
import { useSharedValue } from "@openducktor/frontend-core/lib/use-shared-value";
import { Editor, Node } from "@tiptap/core";
import { UndoRedo } from "@tiptap/extensions/undo-redo";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState, Selection, type Transaction } from "@tiptap/pm/state";
import type { EditorProps, EditorView } from "@tiptap/pm/view";
import {
  type RefObject,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { useStableCallback } from "@/lib/use-stable-callback";
import { cn } from "@/lib/utils";
import { createChipNode, createShownChips, type ShownChips } from "./composer-chip-view";
import {
  caretToPosition,
  dispatchUndoStep,
  documentToSegments,
  positionToCaret,
  replaceDocument,
  segmentsToDocument,
  selectPosition,
  sliceToText,
  textToSlice,
  withNewChipIds,
} from "./composer-document";
import type { ComposerEditorProps } from "./composer-editor";
import { EDITOR_TEXT_ALIGNMENT } from "./composer-placeholder";
import { handleComposerKey } from "./composer-keymap";
import { readPastedImages } from "./composer-paste";
import {
  type ComposerMenu,
  type ComposerMenuController,
  useComposerMenu,
} from "./use-composer-menu";

const ComposerDocumentNode = Node.create({ name: "doc", topNode: true, content: "paragraph+" });
const ComposerParagraphNode = Node.create({
  name: "paragraph",
  content: "inline*",
  parseHTML: () => [{ tag: "p" }],
  renderHTML: () => ["p", ["span", { class: EDITOR_TEXT_ALIGNMENT }, 0]],
});
const ComposerTextNode = Node.create({ name: "text", group: "inline" });

/** The styles that the engine needs. Its own style sheet also turns off the ligatures of the font. */
const ENGINE_CLASS_NAME =
  "relative whitespace-pre-wrap break-words [&_.ProseMirror-separator]:inline! [&_.ProseMirror-separator]:size-0!";

const createEditor = (
  chips: ShownChips,
  onTransaction: (transaction: Transaction) => void,
): Editor =>
  new Editor({
    element: null,
    injectCSS: false,
    extensions: [
      ComposerDocumentNode,
      ComposerParagraphNode,
      ComposerTextNode,
      createChipNode(chips),
      UndoRedo,
    ],
    onTransaction: ({ transaction }) => onTransaction(transaction),
  });

/** The draft of a transaction that shows a known draft, such as a picked menu row. */
const SHOWN_DRAFT = "composerShownDraft";
/** Marks a transaction that follows a draft change from outside the editor. */
const FROM_OUTSIDE = "composerFromOutside";

type UseComposerEditorArgs = Omit<ComposerEditorProps, "placeholder"> & {
  /** Turns the session links of pasted text into chips, or null when the composer offers no sessions. */
  resolvePastedText: ((text: string) => Promise<AgentChatComposerSegment[] | null>) | null;
  /** The open menu. The focus can move between it and the editor. */
  menuRef: RefObject<HTMLElement | null>;
  /** The attributes that tell assistive technology about the open menu. */
  readAria: (menu: ComposerMenu | null) => Record<string, string>;
};

/** What the document shows now. It is ahead of the `draft` prop until the parent renders. */
type ShownDraft = {
  /** Null before the first draft. */
  draftKey: string | null;
  draft: AgentChatComposerDraft;
  /**
   * The segments that came from the editor or already went in it. The parent gives them back later,
   * sometimes after a newer edit, so they never change the document again.
   */
  echoes: WeakSet<AgentChatComposerSegment[]>;
};

type ComposerEditorController = {
  editor: Editor;
  /** The element that holds the text. */
  hostRef: RefObject<HTMLDivElement | null>;
  chips: ShownChips;
  menus: ComposerMenuController;
  pickRow: (index: number) => void;
  focus: () => boolean;
  focusEnd: () => void;
  acceptPrediction: () => void;
};

/**
 * Runs the editing engine of the composer. Each change is a transaction of its history, so undo
 * and redo reach chips, line breaks, recalled prompts, and pastes as they reach typed text.
 */
export const useComposerEditor = ({
  ref,
  draftKey,
  draft,
  onDraftChange,
  onSubmit,
  onAddFiles,
  catalog,
  disabled,
  promptRecall,
  prediction = null,
  field = {},
  resolvePastedText,
  menuRef,
  readAria,
}: UseComposerEditorArgs): ComposerEditorController => {
  const menus = useComposerMenu(catalog, disabled);
  const shownRef = useRef<ShownDraft>({ draftKey: null, draft, echoes: new WeakSet() });

  const readCaret = (view: EditorView): AgentChatComposerFocusTarget | null =>
    positionToCaret(view.state.doc, shownRef.current.draft.segments, view.state.selection.head);

  const handleTransaction = useStableCallback((transaction: Transaction): void => {
    const { view } = editor;
    if (transaction.getMeta(FROM_OUTSIDE)) {
      // An open menu follows its text, which can now be in another segment of the draft.
      if (menus.menu) menus.sync(shownRef.current.draft, readCaret(view));
      return;
    }
    const shownDraft: AgentChatComposerDraft | undefined = transaction.getMeta(SHOWN_DRAFT);
    if (transaction.docChanged || shownDraft) {
      const { draft: previous, echoes } = shownRef.current;
      const next = shownDraft ?? {
        ...previous,
        segments: documentToSegments(view.state.doc, previous.segments),
      };
      shownRef.current.draft = next;
      echoes.add(next.segments);
      onDraftChange(next);
    }
    if (shownDraft) menus.close();
    else if (transaction.docChanged || transaction.selectionSet)
      menus.sync(shownRef.current.draft, readCaret(view));
  });

  /** Shows the result of a draft edit as one undo step. Without a caret, it goes to the end. */
  const show = (view: EditorView, result: AgentChatComposerDraftEditResult): void => {
    const { schema } = view.state;
    const transaction = replaceDocument(
      view.state,
      segmentsToDocument(schema, result.draft.segments),
    );
    selectPosition(
      transaction,
      caretToPosition(transaction.doc, result.draft.segments, result.focusTarget),
    );
    transaction.setMeta(SHOWN_DRAFT, result.draft);
    dispatchUndoStep(view, transaction);
  };

  const pickRow = (index: number): void => {
    const edit = menus.editFor(index);
    const result = edit && applyComposerDraftEdit(shownRef.current.draft, edit);
    if (!result) return;
    show(editor.view, result);
    editor.view.focus();
  };

  const acceptPrediction = (): void => {
    // A key or a click can come after the user typed, so the prediction never joins other content.
    const accepted = prediction && acceptedPredictionDraft(shownRef.current.draft, prediction.text);
    if (accepted) show(editor.view, { draft: accepted, focusTarget: null });
    editor.view.focus();
  };

  /**
   * Turns the session links of text that the user just pasted into the chips that the host
   * confirms. The text is already in the draft, so a send during the check sends it as text.
   */
  const convertPastedText = (view: EditorView, text: string): void => {
    const caretAtPaste = readCaret(view);
    if (!caretAtPaste || !resolvePastedText) return;
    const pastedIn = shownRef.current.draftKey;
    void convertPastedSessionLinks({
      text,
      draftAtPaste: shownRef.current.draft,
      caretAtPaste,
      resolve: resolvePastedText,
      readCurrent: () => ({ draft: shownRef.current.draft, caret: readCaret(view) }),
    }).then(
      (result) => {
        if (result && !view.isDestroyed && shownRef.current.draftKey === pastedIn)
          show(view, result);
      },
      (error) => {
        toast.error(SESSION_LINK_CHECK_FAILED_TITLE, {
          description: sessionLinkCheckFailedDescription(error),
        });
      },
    );
  };

  const insertText = (view: EditorView, text: string): void => {
    const normalized = text.replace(/\r\n?/g, "\n");
    const transaction = view.state.tr.replaceSelection(textToSlice(view.state.schema, normalized));
    dispatchUndoStep(view, transaction);
    convertPastedText(view, normalized);
  };

  const handleKeyDown = useStableCallback((view: EditorView, event: KeyboardEvent): boolean =>
    handleComposerKey(view, event, {
      menus,
      pickRow,
      onSubmit,
      acceptPrediction: prediction && acceptPrediction,
      promptRecall,
      draft: shownRef.current.draft,
      showRecalledDraft: (recalled) => show(view, { draft: recalled, focusTarget: null }),
    }),
  );
  const handlePaste = useStableCallback((view: EditorView, event: ClipboardEvent): boolean => {
    const { clipboardData } = event;
    if (!clipboardData) return false;
    const images = readPastedImages(clipboardData);
    if (images.length > 0) {
      menus.close();
      onAddFiles(images);
    } else {
      const text = clipboardData.getData("text/plain");
      if (text) insertText(view, text);
    }
    return true;
  });
  /** Dropped files go to the chat around the editor, and dropped text goes in as plain text. */
  const handleDrop = useStableCallback((view: EditorView, event: DragEvent): boolean => {
    if (view.dragging || !event.dataTransfer) return false;
    const text = event.dataTransfer.types.includes("Files")
      ? ""
      : event.dataTransfer.getData("text/plain");
    const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
    if (text && position !== undefined) {
      view.dispatch(selectPosition(view.state.tr, position));
      insertText(view, text);
      view.focus();
    }
    return true;
  });
  const handleFocus = useStableCallback((view: EditorView): boolean => {
    menus.sync(shownRef.current.draft, readCaret(view));
    return false;
  });
  const handleBlur = useStableCallback((_view: EditorView, event: FocusEvent): boolean => {
    const target = event.relatedTarget;
    if (!(target instanceof globalThis.Node && menuRef.current?.contains(target))) menus.close();
    return false;
  });

  const isEmpty = !draftHasMeaningfulContent(draft);
  const attributes = useSharedValue<Record<string, string>>({
    role: "combobox",
    "data-composer-editor": "",
    "aria-label": "Message composer",
    "aria-autocomplete": "list",
    "aria-disabled": String(disabled),
    spellcheck: "false",
    tabindex: disabled ? "-1" : "0",
    ...Object.fromEntries(
      Object.entries(field)
        .filter(([name, value]) => name !== "className" && value !== undefined)
        .map(([name, value]) => [name, String(value)]),
    ),
    ...readAria(menus.menu?.status.isVisible ? menus.menu : null),
    class: cn(
      ENGINE_CLASS_NAME,
      "min-h-11 max-h-[220px] overflow-y-auto px-3 py-2.5 text-[15px] leading-6 outline-none",
      isEmpty && "selection:bg-transparent [&_*::selection]:bg-transparent",
      disabled ? "cursor-not-allowed opacity-60" : "cursor-text",
      field.className,
    ),
  });
  const editorProps = useMemo<EditorProps>(
    () => ({
      attributes,
      // The text scrolls only as far as the caret needs, as in a native text field.
      scrollMargin: { top: 0, right: 0, bottom: 0, left: 0 },
      handleKeyDown,
      handlePaste,
      handleDrop,
      handleDOMEvents: {
        focus: handleFocus,
        blur: handleBlur,
        // ProseMirror cancels each Escape, and it ignores one that a dialog already canceled. The
        // parts around the editor need both, so the component handles this key.
        keydown: (_view, event) => event.key === "Escape" && !event.isComposing,
      },
      clipboardTextSerializer: sliceToText,
      transformPasted: withNewChipIds,
    }),
    [attributes, handleBlur, handleDrop, handleFocus, handleKeyDown, handlePaste],
  );
  const [chips] = useState(createShownChips);
  const [editor] = useState(() => createEditor(chips, handleTransaction));
  const hostRef = useRef<HTMLDivElement>(null);
  const [, renderChips] = useReducer((count: number) => count + 1, 0);

  // A hidden session view runs the cleanup of its effects and comes back later. The editor keeps
  // its text, caret, and undo history without a view, and a removed composer leaves nothing behind.
  const isShownRef = useRef(false);
  useLayoutEffect(() => {
    isShownRef.current = true;
    if (editor.isDestroyed) {
      if (!hostRef.current) throw new Error("The composer editor has no element.");
      editor.mount(hostRef.current);
      // The first paint shows the chips that the new view adds.
      renderChips();
    }
    return () => {
      isShownRef.current = false;
      // Strict Mode runs the effects twice in one commit. The view and its focus stay then.
      queueMicrotask(() => {
        if (!isShownRef.current) editor.unmount();
      });
    };
  }, [editor]);
  useLayoutEffect(() => {
    editor.setOptions({ editable: !disabled, editorProps });
  }, [disabled, editor, editorProps]);

  // Shows a draft that did not come from the editor, before the browser paints.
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

  const focus = (): boolean => {
    if (!editor.view.dom.isConnected) return false;
    editor.view.focus();
    return editor.view.hasFocus();
  };
  const hasFocus = (): boolean => {
    const { dom } = editor.view;
    return dom.contains(dom.ownerDocument.activeElement);
  };
  useImperativeHandle(ref, () => ({
    focus,
    hasFocus,
    insert: (excerpt) => {
      const result =
        editor.isEditable &&
        insertTerminalExcerptInDraft(shownRef.current.draft, excerpt, readCaret(editor.view));
      if (!result) return false;
      show(editor.view, result);
      return true;
    },
  }));

  return {
    editor,
    hostRef,
    chips,
    menus,
    pickRow,
    focus,
    focusEnd: () => {
      const { view } = editor;
      view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
      view.focus();
    },
    acceptPrediction,
  };
};
