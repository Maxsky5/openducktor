import type { WorkspaceFileTreeEntry } from "@openducktor/contracts";

/** The files of a tree, ready for many searches. */
export type FilePathIndex = {
  paths: readonly string[];
  lowerPaths: readonly string[];
  /** The index of the first character of the file name in each path. */
  nameStarts: readonly number[];
};

export type FilePathMatch = {
  path: string;
  nameStart: number;
  /** The indexes of the matched characters in `path`. */
  positions: readonly number[];
};

const FILE_SEARCH_RESULT_LIMIT = 50;

export const buildFilePathIndex = (
  entries: readonly WorkspaceFileTreeEntry[] | undefined,
): FilePathIndex => {
  const paths: string[] = [];
  const lowerPaths: string[] = [];
  const nameStarts: number[] = [];
  for (const entry of entries ?? []) {
    if (entry.kind !== "file") continue;
    paths.push(entry.path);
    lowerPaths.push(entry.path.toLowerCase());
    nameStarts.push(entry.path.lastIndexOf("/") + 1);
  }
  return { paths, lowerPaths, nameStarts };
};

/** Tells whether the characters of `query` show in `text` in order, from `start`. */
const matchesFrom = (text: string, query: string, start: number): boolean => {
  let next = 0;
  for (let index = start; index < text.length && next < query.length; index += 1) {
    if (text.charCodeAt(index) === query.charCodeAt(next)) next += 1;
  }
  return next === query.length;
};

const WORD_SEPARATORS = "/-_. ";

/** A character that starts a word: the first one, one after a separator, or a capital letter. */
const isWordStart = (original: string, index: number, start: number): boolean => {
  if (index === start) return true;
  const previous = original.charAt(index - 1);
  if (WORD_SEPARATORS.includes(previous)) return true;
  const current = original.charAt(index);
  return previous === previous.toLowerCase() && current !== current.toLowerCase();
};

type Alignment = { score: number; positions: number[] };

/** The next place of `wanted` from `from`: right there, else its next word start, else its next place. */
const nextPlace = (
  original: string,
  lower: string,
  wanted: number,
  from: number,
  start: number,
) => {
  if (lower.charCodeAt(from) === wanted) return from;
  let first = -1;
  for (let probe = from; probe < lower.length; probe += 1) {
    if (lower.charCodeAt(probe) !== wanted) continue;
    if (isWordStart(original, probe, start)) return probe;
    if (first < 0) first = probe;
  }
  return first;
};

/**
 * The best way to place the characters of the query in `text` from `start`. Each character that
 * starts a word or follows the previous match scores two points, so `spanel` marks `s` and `panel`
 * in `session-panel.tsx`.
 */
const bestAlignment = (
  original: string,
  lower: string,
  query: string,
  start: number,
): Alignment | null => {
  let best: Alignment | null = null;
  for (let first = lower.indexOf(query.charAt(0), start); first >= 0;) {
    const positions = [first];
    let score = isWordStart(original, first, start) ? 2 : 0;
    while (positions.length < query.length) {
      const previous = positions[positions.length - 1] ?? first;
      const next = nextPlace(
        original,
        lower,
        query.charCodeAt(positions.length),
        previous + 1,
        start,
      );
      if (next < 0) break;
      if (next === previous + 1) score += 2;
      if (isWordStart(original, next, start)) score += 2;
      positions.push(next);
    }
    if (positions.length === query.length && (best === null || score > best.score)) {
      best = { score, positions };
    }
    first = lower.indexOf(query.charAt(0), first + 1);
  }
  return best;
};

/** The first places of the characters of the query from `start`, for a path that has them. */
const firstAlignment = (lower: string, query: string, start: number): Alignment => {
  const positions: number[] = [];
  for (let index = start; index < lower.length && positions.length < query.length; index += 1) {
    if (lower.charCodeAt(index) === query.charCodeAt(positions.length)) positions.push(index);
  }
  return { score: 0, positions };
};

type Candidate = {
  index: number;
  inName: boolean;
  score: number;
  nameLength: number;
  length: number;
};

/** True when `left` ranks before `right`. */
const ranksBefore = (left: Candidate, right: Candidate, paths: readonly string[]): boolean => {
  if (left.inName !== right.inName) return left.inName;
  if (left.score !== right.score) return left.score > right.score;
  if (left.nameLength !== right.nameLength) return left.nameLength < right.nameLength;
  if (left.length !== right.length) return left.length < right.length;
  return (paths[left.index] ?? "") < (paths[right.index] ?? "");
};

/**
 * Finds the files whose path has the characters of the query in order, with any gaps, and ignores
 * case. A match in the file name ranks above a match only in the folder path. Then a match whose
 * characters start words or follow each other ranks first. On a tie, the shorter file name ranks
 * first, then the shorter path.
 */
export const searchFilePaths = (
  index: FilePathIndex,
  query: string,
  limit: number = FILE_SEARCH_RESULT_LIMIT,
): FilePathMatch[] => {
  const needle = query.replace(/\s+/g, "").toLowerCase();
  if (needle.length === 0) return [];
  const { paths, lowerPaths, nameStarts } = index;
  // The best `limit` matches, in rank order.
  const best: Candidate[] = [];
  const alignments = new Map<number, Alignment>();
  for (let position = 0; position < lowerPaths.length; position += 1) {
    const lowerPath = lowerPaths[position] ?? "";
    if (lowerPath.length < needle.length) continue;
    const nameStart = nameStarts[position] ?? 0;
    const inName = matchesFrom(lowerPath, needle, nameStart);
    if (!inName && (nameStart === 0 || !matchesFrom(lowerPath, needle, 0))) continue;
    // A full list of file name matches has no place for a match only in the folder path.
    const worst = best[best.length - 1];
    if (best.length === limit && worst?.inName && !inName) continue;
    const start = inName ? nameStart : 0;
    // A jump to a word start can skip a letter that a later query letter needs.
    const alignment =
      bestAlignment(paths[position] ?? "", lowerPath, needle, start) ??
      firstAlignment(lowerPath, needle, start);
    const candidate: Candidate = {
      index: position,
      inName,
      score: alignment.score,
      nameLength: lowerPath.length - nameStart,
      length: lowerPath.length,
    };
    if (best.length === limit && worst && !ranksBefore(candidate, worst, paths)) continue;
    let insertAt = best.length;
    while (insertAt > 0) {
      const previous = best[insertAt - 1];
      if (!previous || !ranksBefore(candidate, previous, paths)) break;
      insertAt -= 1;
    }
    best.splice(insertAt, 0, candidate);
    alignments.set(position, alignment);
    if (best.length > limit) best.pop();
  }
  return best.map(({ index: position }) => ({
    path: paths[position] ?? "",
    nameStart: nameStarts[position] ?? 0,
    positions: alignments.get(position)?.positions ?? [],
  }));
};
