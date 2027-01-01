import {
  acceptedPredictionDraft,
  applyComposerDraftEdit,
  insertTerminalExcerptInDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { useSharedValue } from "@openducktor/frontend-core/lib/use-shared-value";
import type { SessionMentionSource } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { Selection } from "@tiptap/pm/state";
import type { EditorProps, EditorView } from "@tiptap/pm/view";
import { type RefObject, useImperativeHandle, useLayoutEffect, useMemo } from "react";
import { useStableCallback } from "@/lib/use-stable-callback";
import { cn } from "@/lib/utils";
import type { ComposerEditorProps } from "./composer-editor";
import { handleComposerKey } from "./composer-keymap";
import { composerMenuOptionId } from "./composer-menu-list";
import { useComposerClipboard } from "./use-composer-clipboard";
import { type ComposerEngine, ENGINE_CLASS_NAME, useComposerEngine } from "./use-composer-engine";
import { type ComposerMenuController, useComposerMenu } from "./use-composer-menu";
import { useShownDraft } from "./use-shown-draft";

type UseComposerEditorArgs = Omit<ComposerEditorProps, "placeholder"> & {
  mentions: SessionMentionSource;
  /** The open menu. The focus can move between it and the editor. */
  menuRef: RefObject<HTMLElement | null>;
  /** The DOM IDs of the rows of the open menu and of the offered prediction. */
  listboxId: string;
  predictionTextId: string;
};

type ComposerEditorController = ComposerEngine & {
  menus: ComposerMenuController;
  pickRow: (index: number) => void;
  focus: () => boolean;
  focusEnd: () => void;
  acceptPrediction: () => void;
};

/**
 * Connects the editing engine to the composer: its keys, menus, clipboard, and attributes. Each
 * change is a transaction of the engine, so undo and redo reach chips, line breaks, recalled
 * prompts, and pastes as they reach typed text.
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
  mentions,
  menuRef,
  listboxId,
  predictionTextId,
}: UseComposerEditorArgs): ComposerEditorController => {
  const menus = useComposerMenu(catalog, disabled);
  const { editor, hostRef, chips } = useComposerEngine();
  const shown = useShownDraft({ editor, draftKey, draft, onDraftChange, menus });
  const clipboard = useComposerClipboard({
    editor,
    shown,
    closeMenu: menus.close,
    onAddFiles,
    mentions,
  });

  const pickRow = (index: number): void => {
    const edit = menus.editFor(index);
    const result = edit && applyComposerDraftEdit(shown.read(), edit);
    if (!result) return;
    shown.show(result);
    editor.view.focus();
  };

  const acceptPrediction = (): void => {
    // A key or a click can come after the user typed, so the prediction never joins other content.
    const accepted = prediction && acceptedPredictionDraft(shown.read(), prediction.text);
    if (accepted) shown.show({ draft: accepted, focusTarget: null });
    editor.view.focus();
  };

  const handleKeyDown = useStableCallback((view: EditorView, event: KeyboardEvent): boolean =>
    handleComposerKey(view, event, {
      menus,
      pickRow,
      onSubmit,
      acceptPrediction: prediction && acceptPrediction,
      promptRecall,
      draft: shown.read(),
      showRecalledDraft: (recalled) => shown.show({ draft: recalled, focusTarget: null }),
    }),
  );
  const handleFocus = useStableCallback((): boolean => {
    menus.sync(shown.read(), shown.readCaret());
    return false;
  });
  const handleBlur = useStableCallback((_view: EditorView, event: FocusEvent): boolean => {
    const target = event.relatedTarget;
    if (!(target instanceof globalThis.Node && menuRef.current?.contains(target))) menus.close();
    return false;
  });

  const shownMenu = menus.menu?.status.isVisible ? menus.menu : null;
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
    "aria-expanded": String(shownMenu !== null),
    ...(shownMenu && { "aria-controls": listboxId }),
    ...(shownMenu &&
      shownMenu.items.length > 0 && {
        "aria-activedescendant": composerMenuOptionId(listboxId, shownMenu.activeIndex),
      }),
    ...(prediction && { "aria-describedby": predictionTextId }),
    class: cn(
      ENGINE_CLASS_NAME,
      "min-h-11 max-h-[220px] overflow-y-auto px-3 py-2.5 text-[15px] outline-none",
      isEmpty && "selection:bg-transparent [&_*::selection]:bg-transparent",
      disabled ? "cursor-not-allowed opacity-60" : "cursor-text",
      field.className,
      // After the field, because a font size such as `text-sm` takes the line height before it.
      "leading-6",
    ),
  });
  const editorProps = useMemo<EditorProps>(
    () => ({
      ...clipboard,
      attributes,
      // The text scrolls only as far as the caret needs, as in a native text field.
      scrollMargin: { top: 0, right: 0, bottom: 0, left: 0 },
      handleKeyDown,
      handleDOMEvents: {
        focus: handleFocus,
        blur: handleBlur,
        // ProseMirror cancels each Escape, and it ignores one that a dialog already canceled. The
        // parts around the editor need both, so the component handles this key.
        keydown: (_view, event) => event.key === "Escape" && !event.isComposing,
      },
    }),
    [attributes, clipboard, handleBlur, handleFocus, handleKeyDown],
  );
  useLayoutEffect(() => {
    editor.setOptions({ editable: !disabled, editorProps });
  }, [disabled, editor, editorProps]);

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
        editor.isEditable && insertTerminalExcerptInDraft(shown.read(), excerpt, shown.readCaret());
      if (!result) return false;
      shown.show(result);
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
