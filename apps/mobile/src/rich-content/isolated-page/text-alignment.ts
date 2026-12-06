/**
 * Lines up the citation text of the app with the text that an isolated page draws, to find a
 * passage of one in the other. The two texts come from two renderers, so each can have text that
 * the other lacks: the page shows image labels and footnote numbers, and the app text has the
 * source of math that the page draws as pictures. Whitespace never counts.
 *
 * The walk takes equal characters in order. Where they differ, it looks for the smallest skip in
 * one or both texts after which the next characters agree again. A passage maps to the characters
 * that the walk paired inside it.
 */
import { compactText } from "@openducktor/frontend-core/citations/compact-text";

/** A part of a text, from `start` to `end`, without `end`. */
export type TextRange = { readonly start: number; readonly end: number };

/** The characters that must agree after a skip, so a skip does not pair a chance match. */
const ANCHOR_LENGTH = 8;
/** The longest total skip. A longer difference stops the walk, and later text stays unpaired. */
const MAX_SKIP = 600;

/** True when the next characters of both texts agree, up to the anchor or the end of a text. */
const agreeAt = (source: string, i: number, target: string, j: number): boolean => {
  const length = Math.min(ANCHOR_LENGTH, source.length - i, target.length - j);
  if (length <= 0) return i >= source.length && j >= target.length;
  for (let offset = 0; offset < length; offset += 1) {
    if (source.charCodeAt(i + offset) !== target.charCodeAt(j + offset)) return false;
  }
  return true;
};

/**
 * Where the walk goes on after two characters differ. A skip in one text comes first: text that
 * only the target has, such as an image label, or text that only the source has, such as math
 * source. Repeated words could match a shorter skip in both texts by chance, so a skip in both
 * texts, such as math source beside a page label, is the last choice.
 */
const findResume = (
  source: string,
  i: number,
  target: string,
  j: number,
): [number, number] | null => {
  for (let skip = 1; skip <= MAX_SKIP; skip += 1) {
    if (j + skip <= target.length && agreeAt(source, i, target, j + skip)) return [i, j + skip];
    if (i + skip <= source.length && agreeAt(source, i + skip, target, j)) return [i + skip, j];
  }
  for (let skip = 2; skip <= MAX_SKIP; skip += 1) {
    for (let sourceSkip = 1; sourceSkip < skip; sourceSkip += 1) {
      const targetSkip = skip - sourceSkip;
      if (i + sourceSkip > source.length || j + targetSkip > target.length) continue;
      if (agreeAt(source, i + sourceSkip, target, j + targetSkip)) {
        return [i + sourceSkip, j + targetSkip];
      }
    }
  }
  return null;
};

/** The index in `target` of each character of `source` that the walk pairs, or -1. */
const pairCharacters = (source: string, target: string): Int32Array => {
  const pairs = new Int32Array(source.length).fill(-1);
  let i = 0;
  let j = 0;
  while (i < source.length && j < target.length) {
    if (source[i] === target[j]) {
      pairs[i] = j;
      i += 1;
      j += 1;
      continue;
    }
    const resume = findResume(source, i, target, j);
    if (resume === null) break;
    [i, j] = resume;
  }
  return pairs;
};

/**
 * The range in `target` that shows the `range` of `source`, or null when the walk pairs less than
 * half of the characters of the passage.
 */
export const alignTextRange = (
  source: string,
  range: TextRange,
  target: string,
): TextRange | null => {
  const from = compactText(source);
  const to = compactText(target);
  const first = from.offsets.findIndex((offset) => offset >= range.start);
  const afterLast = from.offsets.findIndex((offset) => offset >= range.end);
  const end = afterLast === -1 ? from.offsets.length : afterLast;
  if (first === -1 || first >= end) return null;
  const pairs = pairCharacters(from.text, to.text);
  let paired = 0;
  let firstPair = -1;
  let lastPair = -1;
  for (let index = first; index < end; index += 1) {
    const pair = pairs[index]!;
    if (pair < 0) continue;
    paired += 1;
    if (firstPair === -1) firstPair = pair;
    lastPair = pair;
  }
  if (paired * 2 < end - first) return null;
  return { start: to.offsets[firstPair]!, end: to.offsets[lastPair]! + 1 };
};
