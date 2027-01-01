import type {
  AgentChatComposerDraft,
  AgentChatComposerFocusTarget,
  AgentChatComposerSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { formatTerminalExcerptSource } from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { modelMentionLabel } from "@openducktor/contracts";
import { Fragment, type Node as ProseMirrorNode, type Schema, Slice } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/**
 * The composer draft as an editor document, and back. Each line of a text is a paragraph, and each
 * chip is one atomic node that holds its draft segment. Nothing stores the document.
 */

export const CHIP_NODE = "chip";

export type ComposerChipSegment = Exclude<AgentChatComposerSegment, { kind: "text" }>;

type ComposerSegments = AgentChatComposerDraft["segments"];

export const chipSegmentOf = (node: ProseMirrorNode): ComposerChipSegment => node.attrs["segment"];

/** The text that a chip gives to a copy. */
export const chipText = (segment: ComposerChipSegment): string => {
  switch (segment.kind) {
    case "slash_command":
      return `/${segment.command.trigger}`;
    case "file_reference":
      return segment.file.name;
    case "skill_mention":
      return segment.skill.name;
    case "subagent_reference":
      return segment.subagent.name;
    case "terminal_excerpt":
      return formatTerminalExcerptSource(segment.excerpt);
    case "model_mention":
      return modelMentionLabel(segment.target);
    case "pull_request_reference":
      return pullRequestChipLabel(segment.pullRequest);
    case "session_mention":
      return segment.label;
  }
};

export const segmentsToDocument = (schema: Schema, segments: ComposerSegments): ProseMirrorNode => {
  const lines: ProseMirrorNode[][] = [[]];
  for (const segment of segments) {
    if (segment.kind !== "text") {
      lines.at(-1)?.push(schema.node(CHIP_NODE, { segment }));
      continue;
    }
    for (const [index, line] of segment.text.split("\n").entries()) {
      if (index > 0) lines.push([]);
      if (line) lines.at(-1)?.push(schema.text(line));
    }
  }
  return schema.node(
    "doc",
    null,
    lines.map((line) => schema.node("paragraph", null, line)),
  );
};

/**
 * The segments of a document, with one text around each chip. A text keeps the ID that it had after
 * the same chip in `previous`.
 */
export const documentToSegments = (
  document: ProseMirrorNode,
  previous: ComposerSegments,
): ComposerSegments => {
  const textIds = new Map<string | null, string>();
  let chipId: string | null = null;
  for (const segment of previous) {
    if (segment.kind !== "text") chipId = segment.id;
    else if (!textIds.has(chipId)) textIds.set(chipId, segment.id);
  }

  const segments: ComposerSegments = [];
  let text = "";
  chipId = null;
  document.forEach((paragraph, _offset, index) => {
    if (index > 0) text += "\n";
    paragraph.forEach((node) => {
      if (node.type.name !== CHIP_NODE) {
        text += node.text ?? "";
        return;
      }
      const chip = chipSegmentOf(node);
      segments.push(createTextSegment(text, textIds.get(chipId)), chip);
      chipId = chip.id;
      text = "";
    });
  });
  segments.push(createTextSegment(text, textIds.get(chipId)));
  return segments;
};

/** The positions that a text takes in the document. A letter takes one, and a line break two. */
const textSize = (text: string): number => text.length + text.split("\n").length - 1;

/** The place in the draft of a document position. `segments` are the segments of the document. */
export const positionToCaret = (
  document: ProseMirrorNode,
  segments: ComposerSegments,
  position: number,
): AgentChatComposerFocusTarget | null => {
  let caret: AgentChatComposerFocusTarget | null = null;
  let start = 1;
  for (const segment of segments) {
    if (segment.kind !== "text") {
      start += 1;
      continue;
    }
    const end = start + textSize(segment.text);
    const inText = Math.max(start, Math.min(position, end));
    caret = {
      segmentId: segment.id,
      offset: document.textBetween(start, inText, "\n").length,
    };
    if (position <= end) return caret;
    start = end;
  }
  return caret;
};

/** The document position of a place in the draft, or the end of the document without one. */
export const caretToPosition = (
  segments: ComposerSegments,
  caret: AgentChatComposerFocusTarget | null,
): number => {
  let position = 1;
  for (const segment of segments) {
    if (segment.kind !== "text") position += 1;
    else if (segment.id === caret?.segmentId)
      return position + textSize(segment.text.slice(0, caret.offset));
    else position += textSize(segment.text);
  }
  return position;
};

/** Plain text as an insertable slice. Each line of it, also an empty one, is a paragraph. */
export const textToSlice = (schema: Schema, text: string): Slice => {
  const document = segmentsToDocument(schema, [createTextSegment(text.replace(/\r\n?/g, "\n"))]);
  return new Slice(document.content, 1, 1);
};

/** The plain text of a copied slice. */
export const sliceToText = (slice: Slice): string =>
  slice.content.textBetween(0, slice.content.size, "\n", (node) => chipText(chipSegmentOf(node)));

/** A copy of a slice with another segment in each chip. */
export const mapChips = (
  slice: Slice,
  change: (segment: ComposerChipSegment) => ComposerChipSegment,
): Slice => {
  const changeIn = (fragment: Fragment): Fragment => {
    const nodes: ProseMirrorNode[] = [];
    fragment.forEach((node) => {
      nodes.push(
        node.type.name === CHIP_NODE
          ? node.type.create({ segment: change(chipSegmentOf(node)) })
          : node.copy(changeIn(node.content)),
      );
    });
    return Fragment.fromArray(nodes);
  };
  return new Slice(changeIn(slice.content), slice.openStart, slice.openEnd);
};

/**
 * Turns the document into `next` with one small replacement, so the selection keeps its place. When
 * the change can be at two places, such as a message that returns before the same text, it takes the
 * first one.
 */
export const replaceDocument = (state: EditorState, next: ProseMirrorNode): Transaction => {
  const transaction = state.tr;
  let start = state.doc.content.findDiffStart(next.content);
  const end = state.doc.content.findDiffEnd(next.content);
  if (start === null || !end) return transaction;
  start = Math.min(start, end.a, end.b);
  return transaction.replace(start, end.a, next.slice(start, end.b));
};

export const selectPosition = (transaction: Transaction, position: number): Transaction =>
  transaction.setSelection(TextSelection.create(transaction.doc, position));

/** Applies a change that undo takes back alone, without the text typed just before or after it. */
export const dispatchUndoStep = (view: EditorView, transaction: Transaction): void => {
  view.dispatch(closeHistory(transaction).scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
};
