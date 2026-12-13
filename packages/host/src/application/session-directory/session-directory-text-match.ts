const LEGACY_DIACRITIC_REGEX = /\p{Diacritic}/gu;
// Restrict accent stripping to combining marks so spacing punctuation (`·`, `^`, `` ` ``) stays
// intact for word-boundary detection and literal matching.
const COMBINING_DIACRITIC_REGEX = /(?=\p{M})\p{Diacritic}/gu;
const WORD_CHAR_REGEX = /[\p{L}\p{N}]/u;
const UPPER_REGEX = /\p{Lu}/u;
const LOWER_REGEX = /\p{Ll}/u;
const SPACE_REGEX = /\s/u;

const NEG_INF = Number.NEGATIVE_INFINITY;

// Fuzzy scoring constants. All scores are normalized by query length so short and long queries
// share a consistent acceptance floor.
const CONTINUATION_BONUS = 16;
const WORD_START_BONUS = 14;
const SEPARATOR_BOUNDARY_BONUS = 8;
const MID_WORD_START_PENALTY = -8;
const END_BOUNDARY_BONUS = 6;
const PREFIX_START_BONUS = 8;
const MIN_FUZZY_NORMALIZED_SCORE = 5.5;

// Single-character acronym jump bounds.
const MAX_ADJACENT_WORD_CHAR_GAP = 24;
const MAX_SINGLE_TO_SINGLE_SKIP_ONE_GAP = 12;
const MAX_SINGLE_MIXED_SKIP_GAP = 16;
const MAX_MID_WORD_ZERO_SKIP_GAP = 16;
const MAX_MID_WORD_ONE_SKIP_GAP = 12;

// Multi-character word-anchored gap penalty cap.
const CAPPED_MULTI_CHAR_GAP = 12;
const CAPPED_MULTI_SKIPPED_WORDS = 3;
const MULTI_GAP_CHAR_TIEBREAK = 0.05;

/** Preprocessed candidate field aligned by Unicode code points. */
export type NormalizedField = {
  readonly chars: readonly string[];
  readonly isWord: readonly boolean[];
  readonly isWordStart: readonly boolean[];
  readonly isBoundaryBefore: readonly boolean[];
  readonly wordIndex: readonly number[];
};

export type DirectOccurrence = {
  /** 0 exact, 1 prefix whole word, 2 prefix partial, 3 whole word, 4 word start, 5 mid-word. */
  readonly level: number;
  readonly position: number;
};

/** Lowercase string with diacritics removed, used for `order: "recent"` substring checks. */
export const foldText = (value: string): string =>
  value.normalize("NFD").replace(LEGACY_DIACRITIC_REGEX, "").toLowerCase();

/** Folded lowercase Unicode code points with combining diacritical marks stripped. */
export const foldCodePoints = (value: string): string[] => {
  const stripped = value.normalize("NFD").replace(COMBINING_DIACRITIC_REGEX, "");
  const chars: string[] = [];
  for (const cp of stripped) {
    for (const lower of cp.toLowerCase()) {
      chars.push(lower);
    }
  }
  return chars;
};

/** True when a folded query contains at least one letter or digit (not punctuation-only). */
export const hasWordCharacter = (chars: readonly string[]): boolean =>
  chars.some((ch) => WORD_CHAR_REGEX.test(ch));

/**
 * Strips combining diacritical marks per Unicode code point while keeping original letter case and
 * spacing punctuation intact to compute word boundaries (spaces, punctuation/separators, camelCase,
 * and acronym-to-word transitions), then lowers each code point.
 */
export const normalizeField = (value: string): NormalizedField => {
  const stripped = Array.from(value.normalize("NFD").replace(COMBINING_DIACRITIC_REGEX, ""));
  const rawWord = stripped.map((cp) => WORD_CHAR_REGEX.test(cp));
  const rawUpper = stripped.map((cp) => UPPER_REGEX.test(cp));
  const rawLower = stripped.map((cp) => LOWER_REGEX.test(cp));
  const rawSpace = stripped.map((cp) => SPACE_REGEX.test(cp));

  const chars: string[] = [];
  const isWord: boolean[] = [];
  const isBoundaryBefore: boolean[] = [];
  const isWordStart: boolean[] = [];
  const wordIndex: number[] = [];

  let currentWord = -1;

  for (let i = 0; i < stripped.length; i += 1) {
    const boundaryBeforeRaw =
      i === 0 ||
      rawWord[i - 1] !== rawWord[i] ||
      rawSpace[i - 1] !== rawSpace[i] ||
      (rawLower[i - 1] === true && rawUpper[i] === true) ||
      (rawUpper[i - 1] === true &&
        rawUpper[i] === true &&
        i + 1 < stripped.length &&
        rawLower[i + 1] === true);

    const lowered = Array.from(stripped[i]!.toLowerCase());
    for (let j = 0; j < lowered.length; j += 1) {
      const ch = lowered[j]!;
      const word = WORD_CHAR_REGEX.test(ch);
      const boundary = j === 0 && boundaryBeforeRaw;
      const wordStart = word && boundary;
      if (wordStart) currentWord += 1;
      chars.push(ch);
      isWord.push(word);
      isBoundaryBefore.push(boundary);
      isWordStart.push(wordStart);
      wordIndex.push(currentWord);
    }
  }
  isBoundaryBefore.push(true);

  return { chars, isWord, isWordStart, isBoundaryBefore, wordIndex };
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
  field: NormalizedField,
  queryChars: readonly string[],
): DirectOccurrence | null => {
  const queryLen = queryChars.length;
  const maxStart = field.chars.length - queryLen;
  if (queryLen === 0 || maxStart < 0) return null;

  let best: DirectOccurrence | null = null;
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
    const level = directLevelAt(field, start, queryLen);
    if (best === null || level < best.level || (level === best.level && start < best.position)) {
      best = { level, position: start };
      if (level === 0) return best;
    }
  }
  return best;
};

const startPosPenalty = (start: number): number => Math.min(start, 24) * 0.4 + start * 0.02;

const singleGapPenalty = (charGap: number, skippedWords: number): number =>
  skippedWords === 0
    ? Math.min(charGap, 8) * 1.2 + Math.max(0, charGap - 8) * 0.25
    : charGap * 1.5 + skippedWords * 10;

const cappedMultiGapPenalty = (charGap: number, skippedWords: number): number =>
  Math.min(charGap, CAPPED_MULTI_CHAR_GAP) * 1.0 +
  Math.min(skippedWords, CAPPED_MULTI_SKIPPED_WORDS) * 2.0 +
  charGap * MULTI_GAP_CHAR_TIEBREAK;

// DP state slots per `(position, hasWordAnchor)`:
// 0: SINGLE (len 1, boundary-anchored; exitable)
// 1: MULTI_ANCHORED (len >= 2, boundary-anchored; exitable)
// 2: MULTI_MID (len >= 2, mid-word; exitable)
// 3: PENDING_MID_1 (len 1, mid-word; must extend at q+1, t+1)
// 4: PENDING_MULTI_ANCHORED (len 1, boundary-anchored via multi-char jump; must extend at q+1, t+1)
const STATE_STRIDE = 10;
const stateIndex = (posIdx: number, kind: number, anchor: 0 | 1): number =>
  posIdx * STATE_STRIDE + kind * 2 + anchor;

const KIND_SINGLE = 0;
const KIND_MULTI_ANCHORED = 1;
const KIND_MULTI_MID = 2;
const KIND_PENDING_MID_1 = 3;
const KIND_PENDING_MULTI_ANCHORED = 4;

/**
 * Bounded run-based fuzzy subsequence matcher.
 *
 * Returns a query-length-normalized score when an alignment meets all structural invariants and
 * exceeds the absolute quality floor, or null otherwise.
 */
export const scoreFuzzyInField = (
  field: NormalizedField,
  queryChars: readonly string[],
): number | null => {
  const m = queryChars.length;
  const n = field.chars.length;
  if (m < 2 || m >= n) return null;

  const positions: number[][] = [];
  let minTextIndex = 0;
  for (let q = 0; q < m; q += 1) {
    const target = queryChars[q]!;
    const hits: number[] = [];
    for (let t = minTextIndex; t <= n - (m - q); t += 1) {
      if (field.chars[t] === target) hits.push(t);
    }
    if (hits.length === 0) return null;
    positions.push(hits);
    minTextIndex = hits[0]! + 1;
  }

  let prevPositions = positions[0]!;
  let prevDp = new Float64Array(prevPositions.length * STATE_STRIDE);
  prevDp.fill(NEG_INF);

  for (let p = 0; p < prevPositions.length; p += 1) {
    const t = prevPositions[p]!;
    const prefix = t === 0 ? PREFIX_START_BONUS : 0;
    const posCost = startPosPenalty(t);
    if (field.isBoundaryBefore[t]) {
      const anchor: 0 | 1 = field.isWordStart[t] ? 1 : 0;
      const startBonus = field.isWordStart[t] ? WORD_START_BONUS : SEPARATOR_BOUNDARY_BONUS;
      prevDp[stateIndex(p, KIND_SINGLE, anchor)] = startBonus + prefix - posCost;
    } else {
      prevDp[stateIndex(p, KIND_PENDING_MID_1, 0)] = MID_WORD_START_PENALTY - posCost;
    }
  }

  for (let q = 1; q < m; q += 1) {
    const currPositions = positions[q]!;
    const currDp = new Float64Array(currPositions.length * STATE_STRIDE);
    currDp.fill(NEG_INF);

    const prevCount = prevPositions.length;
    const prevEndBonus = new Float64Array(prevCount);
    for (let pp = 0; pp < prevCount; pp += 1) {
      prevEndBonus[pp] = field.isBoundaryBefore[prevPositions[pp]! + 1] ? END_BOUNDARY_BONUS : 0;
    }

    let farPointer = 0;
    const farBestMulti: [number, number] = [NEG_INF, NEG_INF];
    let adjPointer = 0;

    for (let cp = 0; cp < currPositions.length; cp += 1) {
      const t = currPositions[cp]!;
      const currWord = field.wordIndex[t]!;
      const currBoundary = field.isBoundaryBefore[t] === true;
      const currWordStart = field.isWordStart[t] === true;
      const currStartBonus = currWordStart
        ? WORD_START_BONUS
        : currBoundary
          ? SEPARATOR_BOUNDARY_BONUS
          : MID_WORD_START_PENALTY;

      while (farPointer < prevCount) {
        const pt = prevPositions[farPointer]!;
        const gap = t - pt - 1;
        const skipped = currWord - field.wordIndex[pt]! - 1;
        if (gap < CAPPED_MULTI_CHAR_GAP || skipped < CAPPED_MULTI_SKIPPED_WORDS) break;
        const endBonus = prevEndBonus[farPointer]!;
        for (const anchor of [0, 1] as const) {
          const prevVal = prevDp[stateIndex(farPointer, KIND_MULTI_ANCHORED, anchor)]!;
          if (prevVal === NEG_INF) continue;
          const candidate = prevVal + endBonus + pt * MULTI_GAP_CHAR_TIEBREAK;
          if (candidate > farBestMulti[anchor]) farBestMulti[anchor] = candidate;
        }
        farPointer += 1;
      }

      while (adjPointer < prevCount && prevPositions[adjPointer]! < t - 1) {
        adjPointer += 1;
      }
      if (adjPointer < prevCount && prevPositions[adjPointer] === t - 1) {
        for (const anchor of [0, 1] as const) {
          const nextAnchor: 0 | 1 = anchor === 1 || currWordStart ? 1 : 0;
          const anchoredPrev = Math.max(
            prevDp[stateIndex(adjPointer, KIND_SINGLE, anchor)]!,
            prevDp[stateIndex(adjPointer, KIND_PENDING_MULTI_ANCHORED, anchor)]!,
            prevDp[stateIndex(adjPointer, KIND_MULTI_ANCHORED, anchor)]!,
          );
          if (anchoredPrev !== NEG_INF) {
            const idx = stateIndex(cp, KIND_MULTI_ANCHORED, nextAnchor);
            const nextScore = anchoredPrev + CONTINUATION_BONUS;
            if (nextScore > currDp[idx]!) currDp[idx] = nextScore;
          }
          const midPrev = Math.max(
            prevDp[stateIndex(adjPointer, KIND_PENDING_MID_1, anchor)]!,
            prevDp[stateIndex(adjPointer, KIND_MULTI_MID, anchor)]!,
          );
          if (midPrev !== NEG_INF) {
            const idx = stateIndex(cp, KIND_MULTI_MID, nextAnchor);
            const nextScore = midPrev + CONTINUATION_BONUS;
            if (nextScore > currDp[idx]!) currDp[idx] = nextScore;
          }
        }
      }

      if (currBoundary) {
        const cappedBasePenalty =
          CAPPED_MULTI_CHAR_GAP * 1.0 +
          CAPPED_MULTI_SKIPPED_WORDS * 2.0 +
          (t - 1) * MULTI_GAP_CHAR_TIEBREAK;
        for (const anchor of [0, 1] as const) {
          if (farBestMulti[anchor] === NEG_INF) continue;
          const nextAnchor: 0 | 1 = anchor === 1 || currWordStart ? 1 : 0;
          const idx = stateIndex(cp, KIND_PENDING_MULTI_ANCHORED, nextAnchor);
          const score = farBestMulti[anchor] - cappedBasePenalty + currStartBonus;
          if (score > currDp[idx]!) currDp[idx] = score;
        }
      }

      for (let pp = Math.min(farPointer, prevCount); pp < prevCount; pp += 1) {
        const pt = prevPositions[pp]!;
        if (pt > t - 2) break;
        const charGap = t - pt - 1;
        const skippedWords = Math.max(0, currWord - field.wordIndex[pt]! - 1);
        const endBonus = prevEndBonus[pp]!;

        for (const anchor of [0, 1] as const) {
          const nextAnchor: 0 | 1 = anchor === 1 || currWordStart ? 1 : 0;
          const singlePrev = prevDp[stateIndex(pp, KIND_SINGLE, anchor)]!;
          const multiAnchoredPrev = prevDp[stateIndex(pp, KIND_MULTI_ANCHORED, anchor)]!;
          const multiMidPrev = prevDp[stateIndex(pp, KIND_MULTI_MID, anchor)]!;

          if (currBoundary) {
            if (singlePrev !== NEG_INF) {
              const penalty = singleGapPenalty(charGap, skippedWords);
              const base = singlePrev + endBonus - penalty + currStartBonus;
              if (
                (skippedWords === 0 && charGap <= MAX_ADJACENT_WORD_CHAR_GAP) ||
                (skippedWords === 1 && charGap <= MAX_SINGLE_TO_SINGLE_SKIP_ONE_GAP)
              ) {
                const idx = stateIndex(cp, KIND_SINGLE, nextAnchor);
                if (base > currDp[idx]!) currDp[idx] = base;
              }
              if (
                (skippedWords === 0 && charGap <= MAX_ADJACENT_WORD_CHAR_GAP) ||
                (skippedWords <= 2 && charGap <= MAX_SINGLE_MIXED_SKIP_GAP)
              ) {
                const idx = stateIndex(cp, KIND_PENDING_MULTI_ANCHORED, nextAnchor);
                if (base > currDp[idx]!) currDp[idx] = base;
              }
            }

            if (multiAnchoredPrev !== NEG_INF) {
              const multiIdx = stateIndex(cp, KIND_PENDING_MULTI_ANCHORED, nextAnchor);
              const multiScore =
                multiAnchoredPrev +
                endBonus -
                cappedMultiGapPenalty(charGap, skippedWords) +
                currStartBonus;
              if (multiScore > currDp[multiIdx]!) currDp[multiIdx] = multiScore;

              if (
                (skippedWords === 0 && charGap <= MAX_ADJACENT_WORD_CHAR_GAP) ||
                (skippedWords <= 1 && charGap <= MAX_SINGLE_MIXED_SKIP_GAP)
              ) {
                const singleIdx = stateIndex(cp, KIND_SINGLE, nextAnchor);
                const singleScore =
                  multiAnchoredPrev +
                  endBonus -
                  singleGapPenalty(charGap, skippedWords) +
                  currStartBonus;
                if (singleScore > currDp[singleIdx]!) currDp[singleIdx] = singleScore;
              }
            }

            if (
              multiMidPrev !== NEG_INF &&
              ((skippedWords === 0 && charGap <= MAX_ADJACENT_WORD_CHAR_GAP) ||
                (skippedWords <= 1 && charGap <= MAX_SINGLE_MIXED_SKIP_GAP))
            ) {
              const score =
                multiMidPrev + endBonus - singleGapPenalty(charGap, skippedWords) + currStartBonus;
              const singleIdx = stateIndex(cp, KIND_SINGLE, nextAnchor);
              if (score > currDp[singleIdx]!) currDp[singleIdx] = score;
              const pendingIdx = stateIndex(cp, KIND_PENDING_MULTI_ANCHORED, nextAnchor);
              if (score > currDp[pendingIdx]!) currDp[pendingIdx] = score;
            }
          } else if (
            (skippedWords === 0 && charGap <= MAX_MID_WORD_ZERO_SKIP_GAP) ||
            (skippedWords === 1 && charGap <= MAX_MID_WORD_ONE_SKIP_GAP)
          ) {
            const bestExit = Math.max(singlePrev, multiAnchoredPrev, multiMidPrev);
            if (bestExit !== NEG_INF) {
              const idx = stateIndex(cp, KIND_PENDING_MID_1, nextAnchor);
              const score =
                bestExit + endBonus - singleGapPenalty(charGap, skippedWords) + currStartBonus;
              if (score > currDp[idx]!) currDp[idx] = score;
            }
          }
        }
      }
    }

    prevPositions = currPositions;
    prevDp = currDp;
  }

  let bestRaw = NEG_INF;
  for (let p = 0; p < prevPositions.length; p += 1) {
    const t = prevPositions[p]!;
    const endBonus = field.isBoundaryBefore[t + 1] ? END_BOUNDARY_BONUS : 0;
    const bestExitable = Math.max(
      prevDp[stateIndex(p, KIND_SINGLE, 1)]!,
      prevDp[stateIndex(p, KIND_MULTI_ANCHORED, 1)]!,
      prevDp[stateIndex(p, KIND_MULTI_MID, 1)]!,
    );
    if (bestExitable !== NEG_INF) {
      const total = bestExitable + endBonus;
      if (total > bestRaw) bestRaw = total;
    }
  }

  if (bestRaw === NEG_INF) return null;
  const normalized = bestRaw / m;
  return normalized >= MIN_FUZZY_NORMALIZED_SCORE ? normalized : null;
};
