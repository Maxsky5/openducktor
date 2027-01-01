import { describe, expect, test } from "bun:test";
import {
  type AgentChatComposerSegment,
  createFileReferenceSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  caretToPosition,
  documentToSegments,
  positionToCaret,
  replaceDocument,
  segmentsToDocument,
  sliceToText,
  textToSlice,
  withNewChipIds,
} from "./composer-document";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
    chip: { group: "inline", inline: true, atom: true, attrs: { segment: {} } },
  },
});

const chip = (id: string): AgentChatComposerSegment =>
  createFileReferenceSegment({ id, kind: "code", name: `${id}.ts`, path: `src/${id}.ts` }, id);

const SEGMENTS = [
  createTextSegment("one\n\ntwo ", "t1"),
  chip("a"),
  createTextSegment("", "t2"),
  chip("b"),
  createTextSegment(" end\n", "t3"),
];

describe("the composer document", () => {
  test("gives back the draft that it came from, with the IDs of its texts", () => {
    const document = segmentsToDocument(schema, SEGMENTS);
    expect(document.childCount).toBe(4);
    expect(documentToSegments(document, SEGMENTS)).toEqual(SEGMENTS);
  });

  test("maps each caret of the draft to its own position and back", () => {
    const document = segmentsToDocument(schema, SEGMENTS);
    const positions = SEGMENTS.flatMap((segment) =>
      segment.kind === "text"
        ? Array.from({ length: segment.text.length + 1 }, (_, offset) => {
            const caret = { segmentId: segment.id, offset };
            const position = caretToPosition(document, SEGMENTS, caret);
            expect(positionToCaret(document, SEGMENTS, position)).toEqual(caret);
            return position;
          })
        : [],
    );
    expect(new Set(positions).size).toBe(positions.length);
    expect(caretToPosition(document, SEGMENTS, null)).toBe(document.content.size - 1);
  });

  test.each([
    ["text before the same text", "abc", "abc\n\nabc", "ab|c", "abc\n\nab|c"],
    ["a removed line", "one\ntwo", "two", "one\nt|wo", "t|wo"],
  ])("a change from outside keeps the caret in its text: %s", (_name, from, to, at, after) => {
    const doc = segmentsToDocument(schema, [createTextSegment(from, "t")]);
    const caretOf = (text: string) => ({ segmentId: "t", offset: text.indexOf("|") });
    const selection = TextSelection.create(
      doc,
      caretToPosition(doc, [createTextSegment(from, "t")], caretOf(at)),
    );
    const next = segmentsToDocument(schema, [createTextSegment(to, "t")]);
    const changed = replaceDocument(EditorState.create({ doc, selection }), next);
    expect(changed.doc.eq(next)).toBe(true);
    expect(
      positionToCaret(changed.doc, [createTextSegment(to, "t")], changed.selection.head),
    ).toEqual(caretOf(after));
  });

  test("keeps empty lines of pasted text and copies chips as their names", () => {
    expect(sliceToText(textToSlice(schema, "a\r\n\r\nb"))).toBe("a\n\nb");
    const document = segmentsToDocument(schema, SEGMENTS);
    expect(sliceToText(document.slice(0, document.content.size))).toBe("one\n\ntwo a.tsb.ts end\n");
  });

  test("gives the chips of a dropped copy new IDs", () => {
    const document = segmentsToDocument(schema, [chip("a")]);
    const copy = withNewChipIds(document.slice(0, document.content.size));
    const [, copied] = documentToSegments(schema.node("doc", null, copy.content), []);
    expect(copied).toMatchObject({ kind: "file_reference", file: { name: "a.ts" } });
    expect(copied?.id).not.toBe("a");
  });
});
