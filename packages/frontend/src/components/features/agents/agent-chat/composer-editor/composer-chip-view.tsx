import { Node } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  needsSpaceAfterReference,
  needsSpaceBeforeReference,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import type { ReactElement } from "react";
import { createPortal } from "react-dom";
import { createStore, type StoreApi, useStore } from "zustand";
import { AgentChatFileReferenceChip } from "../agent-chat-file-reference-chip";
import { MessageModelMention } from "../agent-chat-model-mention";
import { PullRequestChip } from "../agent-chat-pull-request-reference-chip";
import { AgentChatSessionChip } from "../agent-chat-session-chip";
import { AgentChatSkillReferenceChip } from "../agent-chat-skill-reference-chip";
import { AgentChatSlashCommandChip } from "../agent-chat-slash-command-chip";
import { AgentChatSubagentReferenceChip } from "../agent-chat-subagent-reference-chip";
import { AgentChatTerminalExcerptChip } from "../agent-chat-terminal-excerpt-chip";
import {
  CHIP_NODE,
  type ComposerChipSegment,
  chipSegmentOf,
  chipText,
  dispatchUndoStep,
  selectPosition,
} from "./composer-document";

// A chip is as high as a line and aligns to its top, so a line with a chip keeps its height.
const CHIP_LAYOUT_CLASS_NAME = "mx-0.5 mr-2 max-w-48 align-top";

const isInButton = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("button,a") !== null;

function ComposerChip({
  segment,
  onRemove,
}: {
  segment: ComposerChipSegment;
  onRemove: () => void;
}): ReactElement {
  switch (segment.kind) {
    case "slash_command":
      return (
        <AgentChatSlashCommandChip command={segment.command} className={CHIP_LAYOUT_CLASS_NAME} />
      );
    case "file_reference":
      return (
        <AgentChatFileReferenceChip
          file={segment.file}
          className="ml-0 mr-2 max-w-full align-top"
        />
      );
    case "skill_mention":
      return (
        <AgentChatSkillReferenceChip skill={segment.skill} className={CHIP_LAYOUT_CLASS_NAME} />
      );
    case "subagent_reference":
      return (
        <AgentChatSubagentReferenceChip
          subagent={segment.subagent}
          className={CHIP_LAYOUT_CLASS_NAME}
        />
      );
    case "terminal_excerpt":
      return (
        <AgentChatTerminalExcerptChip
          excerpt={segment.excerpt}
          className="mx-0.5 mr-2 align-top"
          onRemove={onRemove}
        />
      );
    case "model_mention":
      return <MessageModelMention target={segment.target} className="align-top" />;
    case "pull_request_reference":
      return (
        <PullRequestChip pullRequest={segment.pullRequest} className={CHIP_LAYOUT_CLASS_NAME} />
      );
    case "session_mention":
      return (
        <AgentChatSessionChip
          address={segment.session}
          title={segment.label}
          className="mr-2 align-top"
        />
      );
  }
}

/** A chip that the editor shows: the element that the document holds, and what React draws in it. */
type ShownChip = {
  key: string;
  element: HTMLElement;
  segment: ComposerChipSegment;
  /** Removes the chip and gives the focus to the editor. */
  remove: () => void;
  focusEditor: () => void;
};

export type ShownChips = StoreApi<readonly ShownChip[]>;

export const createShownChips = (): ShownChips => createStore(() => []);

/** Draws each chip of the document with the chip component of the transcript. */
export function ComposerChips({ chips }: { chips: ShownChips }): ReactElement {
  return (
    <>
      {useStore(chips).map(({ key, element, segment, remove, focusEditor }) =>
        // oxlint-disable-next-line architecture/require-page-occluder -- The chip sits in the text of the editor. It is not an overlay.
        createPortal(
          <span
            role="presentation"
            // The editor keeps the focus when the user presses a button of a chip.
            onMouseDown={(event) => {
              if (isInButton(event.target)) event.preventDefault();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") focusEditor();
              else if (event.key === "Backspace" || event.key === "Delete") remove();
              else return;
              event.preventDefault();
            }}
          >
            <ComposerChip segment={segment} onRemove={remove} />
          </span>,
          element,
          key,
        ),
      )}
    </>
  );
}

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

/**
 * Shows the space that the sent message gets between a model mention and a word next to it. The
 * draft has no such space, so it is only a decoration.
 */
const modelMentionSpacing = new Plugin({
  props: {
    decorations: ({ doc }) => {
      const spaced: Decoration[] = [];
      doc.descendants((node, position, parent, index) => {
        if (node.type.name !== CHIP_NODE || chipSegmentOf(node).kind !== "model_mention") return;
        const before = index > 0 ? parent?.child(index - 1).text : undefined;
        const after =
          parent && index + 1 < parent.childCount ? parent.child(index + 1).text : undefined;
        const classNames = [
          before && needsSpaceBeforeReference(before)
            ? "before:whitespace-normal before:content-['_']"
            : "",
          after && needsSpaceAfterReference(after)
            ? "after:whitespace-normal after:content-['_']"
            : "",
        ].filter(Boolean);
        if (classNames.length > 0)
          spaced.push(
            Decoration.node(position, position + node.nodeSize, { class: classNames.join(" ") }),
          );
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
            dispatchUndoStep(
              editor.view,
              editor.state.tr.delete(position, position + node.nodeSize),
            );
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
      modelMentionSpacing,
      new Plugin({ props: { handleDOMEvents: { mousedown: pressChip } } }),
    ],
  });
