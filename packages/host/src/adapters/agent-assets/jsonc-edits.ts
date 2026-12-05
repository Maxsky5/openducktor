import {
  applyEdits,
  type Edit,
  findNodeAtLocation,
  type JSONPath,
  modify,
  parse as parseJsonc,
  type ParseError,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser/lib/esm/main.js";
import { NativeDocumentError, type NativeValue } from "./native-documents";

const requireValidJson = (text: string, path: JSONPath) => {
  const errors: ParseError[] = [];
  parseJsonc(text, errors, { allowTrailingComma: true });
  const first = errors[0];
  if (first) {
    throw new NativeDocumentError(
      `The edit of ${path.join(".")} would leave invalid JSON (${printParseErrorCode(first.error)} at offset ${first.offset}). OpenDucktor did not change the file.`,
    );
  }
};

const editableText = (text: string) => (text.trim() === "" ? "{}\n" : text);

const applyChecked = (base: string, edits: ReadonlyArray<Edit>, path: JSONPath) => {
  const edited = applyEdits(base, [...edits]);
  requireValidJson(edited, path);
  return edited;
};

/**
 * Removes one member or array item, or returns the text when it is missing. jsonc-parser 3.3.1
 * keeps the last character of the last array item when the closing bracket follows it directly,
 * so that removal cuts from the end of the item before it.
 */
const removeJsonValue = (base: string, path: JSONPath) => {
  const tree = parseTree(base, [], { allowTrailingComma: true });
  const node = tree ? findNodeAtLocation(tree, path) : undefined;
  if (!node) return base;
  const items = node.parent?.type === "array" ? (node.parent.children ?? []) : [];
  const previous = items.at(-2);
  if (items.at(-1) !== node || !previous) {
    return applyChecked(base, modify(base, path, undefined, {}), path);
  }
  const offset = previous.offset + previous.length;
  const length = node.offset + node.length - offset;
  return applyChecked(base, [{ offset, length, content: "" }], path);
};

const removeEmptied = (text: string, path: JSONPath): string => {
  if (path.length === 0) return text;
  const tree = parseTree(text, [], { allowTrailingComma: true });
  const node = tree ? findNodeAtLocation(tree, path) : undefined;
  if (!node || (node.type !== "object" && node.type !== "array") || node.children?.length) {
    return text;
  }
  return removeEmptied(removeJsonValue(text, path), path.slice(0, -1));
};

export const editJsonDocument = (
  text: string,
  path: JSONPath,
  value: NativeValue | undefined,
): string => {
  const base = editableText(text);
  if (value === undefined) return removeEmptied(removeJsonValue(base, path), path.slice(0, -1));
  const eol = /\r\n|\r|\n/.exec(base)?.[0] ?? "\n";
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol };
  return applyChecked(base, modify(base, path, value, { formattingOptions }), path);
};

export const appendJsonArrayItem = (
  text: string,
  path: ReadonlyArray<string>,
  value: NativeValue,
): string => {
  const base = editableText(text);
  const tree = parseTree(base, [], { allowTrailingComma: true });
  if (!tree || findNodeAtLocation(tree, [...path])?.type !== "array") {
    return editJsonDocument(base, [...path], [value]);
  }
  const array = findNodeAtLocation(tree, [...path]);
  const last = array?.children?.at(-1);
  const edits = modify(base, [...path, -1], value, { isArrayInsertion: true });
  if (!last) return applyChecked(base, edits, [...path]);
  const lineStart = base.lastIndexOf("\n", last.offset - 1) + 1;
  const indent = /^[ \t]*/.exec(base.slice(lineStart, last.offset))?.[0] ?? "";
  const eol = /\r\n|\r|\n/.exec(base)?.[0] ?? "\n";
  const placed = edits.map((edit) =>
    edit.content.startsWith(",")
      ? { ...edit, content: `,${eol}${indent}${edit.content.slice(1)}` }
      : edit,
  );
  return applyChecked(base, placed, [...path]);
};
