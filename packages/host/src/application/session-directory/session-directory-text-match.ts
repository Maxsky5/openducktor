// Restrict accent stripping to combining marks so spacing punctuation (`·`, `^`, `` ` ``) stays
// intact for word-boundary detection and literal matching.
const COMBINING_DIACRITIC_REGEX = /(?=\p{M})\p{Diacritic}/gu;
const WORD_CHAR_REGEX = /[\p{L}\p{N}]/u;
const UPPER_REGEX = /\p{Lu}/u;
const LOWER_REGEX = /\p{Ll}/u;
const SPACE_REGEX = /\s/u;

// Character classification bitmask for single-pass boundary detection.
const FLAG_WORD = 1;
const FLAG_UPPER = 2;
const FLAG_LOWER = 4;
const FLAG_SPACE = 8;

/** Preprocessed candidate field aligned by Unicode code points. */
export type NormalizedField = {
  readonly chars: readonly string[];
  readonly isWordStart: readonly boolean[];
  readonly isBoundaryBefore: readonly boolean[];
  readonly wordIndex: readonly number[];
};

/** Lazily normalized field: folds code points cheaply first and builds boundaries only on hits. */
export type PreparedField = {
  readonly stripped: string;
  readonly chars: readonly string[];
  normalized: NormalizedField | null;
};

export type DirectOccurrence = {
  /** 0 exact, 1 prefix whole word, 2 prefix partial, 3 whole word, 4 word start, 5 mid-word. */
  readonly level: number;
  readonly position: number;
};

const stripCombiningMarks = (value: string): string =>
  value.normalize("NFD").replace(COMBINING_DIACRITIC_REGEX, "");

const foldStripped = (stripped: string): string[] => {
  const chars: string[] = [];
  for (const cp of stripped) {
    const lower = cp.toLowerCase();
    if (lower.length === 1) {
      chars.push(lower);
    } else {
      for (const loweredCp of lower) chars.push(loweredCp);
    }
  }
  return chars;
};

/** Folded lowercase Unicode code points with combining diacritical marks stripped. */
export const foldCodePoints = (value: string): string[] => foldStripped(stripCombiningMarks(value));

/** True when a folded query contains at least one letter or digit (not punctuation-only). */
export const hasWordCharacter = (chars: readonly string[]): boolean =>
  chars.some((ch) => WORD_CHAR_REGEX.test(ch));

/** Prepares a candidate field cheaply for pre-checks before computing Unicode word boundaries. */
export const prepareField = (value: string): PreparedField => {
  const stripped = stripCombiningMarks(value);
  return { stripped, chars: foldStripped(stripped), normalized: null };
};

const classifyCodePoint = (cp: string): number => {
  if (WORD_CHAR_REGEX.test(cp)) {
    if (UPPER_REGEX.test(cp)) return FLAG_WORD | FLAG_UPPER;
    if (LOWER_REGEX.test(cp)) return FLAG_WORD | FLAG_LOWER;
    return FLAG_WORD;
  }
  return SPACE_REGEX.test(cp) ? FLAG_SPACE : 0;
};

const normalizeStripped = (stripped: string, chars: readonly string[]): NormalizedField => {
  const codePoints = Array.from(stripped);
  const count = codePoints.length;
  const isBoundaryBefore: boolean[] = [];
  const isWordStart: boolean[] = [];
  const wordIndex: number[] = [];

  let currentWord = -1;
  let prevFlags = 0;
  let currFlags = count > 0 ? classifyCodePoint(codePoints[0]!) : 0;

  for (let i = 0; i < count; i += 1) {
    const nextFlags = i + 1 < count ? classifyCodePoint(codePoints[i + 1]!) : 0;
    const boundaryBeforeRaw =
      i === 0 ||
      (prevFlags & FLAG_WORD) !== (currFlags & FLAG_WORD) ||
      (prevFlags & FLAG_SPACE) !== (currFlags & FLAG_SPACE) ||
      ((prevFlags & FLAG_LOWER) !== 0 && (currFlags & FLAG_UPPER) !== 0) ||
      ((prevFlags & FLAG_UPPER) !== 0 &&
        (currFlags & FLAG_UPPER) !== 0 &&
        (nextFlags & FLAG_LOWER) !== 0);

    const lower = codePoints[i]!.toLowerCase();
    if (lower.length === 1) {
      const wordStart = boundaryBeforeRaw && (currFlags & FLAG_WORD) !== 0;
      if (wordStart) currentWord += 1;
      isBoundaryBefore.push(boundaryBeforeRaw);
      isWordStart.push(wordStart);
      wordIndex.push(currentWord);
    } else {
      let first = true;
      for (const ch of lower) {
        const boundary = first && boundaryBeforeRaw;
        const wordStart = boundary && WORD_CHAR_REGEX.test(ch);
        if (wordStart) currentWord += 1;
        isBoundaryBefore.push(boundary);
        isWordStart.push(wordStart);
        wordIndex.push(currentWord);
        first = false;
      }
    }

    prevFlags = currFlags;
    currFlags = nextFlags;
  }
  isBoundaryBefore.push(true);

  return { chars, isWordStart, isBoundaryBefore, wordIndex };
};

/** Computes and caches Unicode word boundaries on `field` the first time a match needs them. */
export const ensureNormalized = (field: PreparedField): NormalizedField => {
  if (field.normalized === null) {
    field.normalized = normalizeStripped(field.stripped, field.chars);
  }
  return field.normalized;
};

const directLevelAt = (field: NormalizedField, start: number, queryLen: number): number => {
  const end = start + queryLen;
  if (start === 0 && end === field.chars.length) return 0;
  const endBoundary = field.isBoundaryBefore[end] === true;
  if (start === 0) return endBoundary ? 1 : 2;
  const startBoundary = field.isBoundaryBefore[start] === true;
  if (startBoundary && endBoundary) return 3;
  if (startBoundary) return 4;
  return 5;
};

/** Evaluates every contiguous occurrence in `field` and returns the strongest `(level, position)`. */
export const bestDirectInField = (
  field: PreparedField,
  queryChars: readonly string[],
): DirectOccurrence | null => {
  const queryLen = queryChars.length;
  const maxStart = field.chars.length - queryLen;
  if (queryLen === 0 || maxStart < 0) return null;

  let best: DirectOccurrence | null = null;
  let normalized: NormalizedField | null = null;
  const first = queryChars[0]!;
  for (let start = 0; start <= maxStart; start += 1) {
    if (field.chars[start] !== first) continue;
    let matched = true;
    for (let offset = 1; offset < queryLen; offset += 1) {
      if (field.chars[start + offset] !== queryChars[offset]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    if (normalized === null) normalized = ensureNormalized(field);
    const level = directLevelAt(normalized, start, queryLen);
    if (best === null || level < best.level || (level === best.level && start < best.position)) {
      best = { level, position: start };
      if (level === 0) return best;
    }
  }
  return best;
};
