import { Node } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  needsSpaceAfterReference,
  needsSpaceBeforeReference,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { createStore, type StoreApi } from "zustand";
import { cn } from "@/lib/utils";
import {
  CHIP_NODE,
  type ComposerChipSegment,
  chipSegmentOf,
  chipText,
  dispatchUndoStep,
  selectPosition,
} from "./composer-document";

/** Tells if an event of a chip is for a button in it. */
export const isInButton = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("button,a") !== null;

/** A chip that the editor shows: the element that the document holds, and what React draws in it. */
type ShownChip = {
  key: string;
  element: HTMLElement;
  segment: ComposerChipSegment;
  /** Removes the chip and puts the caret in its place. */
  remove: () => void;
  focusEditor: () => void;
};

export type ShownChips = StoreApi<readonly ShownChip[]>;

export const createShownChips = (): ShownChips => createStore(() => []);

/** Puts the caret on the side of a chip that the user pressed. */
const pressChip = (view: EditorView, event: globalThis.MouseEvent): boolean => {
  if (!view.editable || !(event.target instanceof Element) || isInButton(event.target))
    return false;
  const chip = event.target.closest("[data-composer-chip]");
  if (!chip) return false;
  const { left, width } = chip.getBoundingClientRect();
  const start = view.posAtDOM(chip, 0, -1);
  const isPastMiddle = event.clientX >= left + width / 2;
  event.preventDefault();
  view.dispatch(selectPosition(view.state.tr, isPastMiddle ? start + 1 : start));
  view.focus();
  return true;
};

/** The space before a chip that has no text before it on its line: a place for the caret. */
const leadingSpace = (
  kind: ComposerChipSegment["kind"],
  previous: ComposerChipSegment["kind"] | undefined,
): string => (kind === "model_mention" && previous === "model_mention" ? "pl-1" : "pl-px");

/**
 * Shows the space that the sent message gets between a model mention and a word next to it, and the
 * place for the caret before a chip without text. The draft has no such space, so it is only a
 * decoration.
 */
const chipSpacing = new Plugin({
  props: {
    decorations: ({ doc }) => {
      const spaced: Decoration[] = [];
      doc.descendants((node, position, parent, index) => {
        if (node.type.name !== CHIP_NODE || !parent) return;
        const { kind } = chipSegmentOf(node);
        const before = index > 0 ? parent.child(index - 1) : null;
        const after = index + 1 < parent.childCount ? parent.child(index + 1) : null;
        const isModel = kind === "model_mention";
        const className = cn(
          !before?.isText && leadingSpace(kind, before ? chipSegmentOf(before).kind : undefined),
          isModel &&
            before?.text &&
            needsSpaceBeforeReference(before.text) &&
            "before:whitespace-normal before:content-['_']",
          isModel &&
            after?.text &&
            needsSpaceAfterReference(after.text) &&
            "after:whitespace-normal after:content-['_']",
        );
        if (className)
          spaced.push(Decoration.node(position, position + node.nodeSize, { class: className }));
      });
      return DecorationSet.create(doc, spaced);
    },
  },
});

/** The one inline node of the editor. It holds the draft segment of its chip. */
export const createChipNode = (chips: ShownChips) =>
  Node.create({
    name: CHIP_NODE,
    group: "inline",
    inline: true,
    atom: true,
    selectable: false,
    draggable: false,
    addAttributes: () => ({ segment: { default: null, rendered: false } }),
    renderHTML: ({ node }) => ["span", chipText(chipSegmentOf(node))],
    addNodeView:
      () =>
      ({ node, editor, getPos }) => {
        const segment = chipSegmentOf(node);
        const element = document.createElement("span");
        element.dataset["composerChip"] = segment.kind;
        const chip: ShownChip = {
          key: crypto.randomUUID(),
          element,
          segment,
          remove: () => {
            const position = getPos();
            if (!editor.isEditable || position === undefined) return;
            const removal = editor.state.tr.delete(position, position + node.nodeSize);
            dispatchUndoStep(editor.view, selectPosition(removal, position));
            editor.view.focus();
          },
          focusEditor: () => editor.view.focus(),
        };
        chips.setState((shown) => [...shown, chip], true);
        return {
          dom: element,
          // React draws the chip, and the document does not read its markup.
          ignoreMutation: () => true,
          // The buttons of a chip and a focused chip take their own events.
          stopEvent: (event) => event.type.startsWith("key") || isInButton(event.target),
          destroy: () => chips.setState((shown) => shown.filter((other) => other !== chip), true),
        };
      },
    addProseMirrorPlugins: () => [
      chipSpacing,
      new Plugin({ props: { handleDOMEvents: { mousedown: pressChip } } }),
    ],
  });
