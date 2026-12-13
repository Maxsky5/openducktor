import {
  ensureNormalized,
  type NormalizedField,
  type PreparedField,
} from "./session-directory-text-match";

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

// DP state slots per `(position, hasWordAnchor)`:
// 0: SINGLE (len 1, boundary-anchored; exitable)
// 1: MULTI_ANCHORED (len >= 2, boundary-anchored; exitable)
// 2: MULTI_MID (len >= 2, mid-word; exitable)
// 3: PENDING_MID_1 (len 1, mid-word; must extend at q+1, t+1)
// 4: PENDING_MULTI_ANCHORED (len 1, boundary-anchored via multi-char jump; must extend at q+1, t+1)
const STATE_STRIDE = 10;
const ANCHORS = [0, 1] as const;
const KIND_SINGLE = 0;
const KIND_MULTI_ANCHORED = 1;
const KIND_MULTI_MID = 2;
const KIND_PENDING_MID_1 = 3;
const KIND_PENDING_MULTI_ANCHORED = 4;

const startPosPenalty = (start: number): number => Math.min(start, 24) * 0.4 + start * 0.02;

const singleGapPenalty = (charGap: number, skippedWords: number): number =>
  skippedWords === 0
    ? Math.min(charGap, 8) * 1.2 + Math.max(0, charGap - 8) * 0.25
    : charGap * 1.5 + skippedWords * 10;

const cappedMultiGapPenalty = (charGap: number, skippedWords: number): number =>
  Math.min(charGap, CAPPED_MULTI_CHAR_GAP) * 1.0 +
  Math.min(skippedWords, CAPPED_MULTI_SKIPPED_WORDS) * 2.0 +
  charGap * MULTI_GAP_CHAR_TIEBREAK;

const canJumpSingleToSingle = (charGap: number, skippedWords: number): boolean =>
  (skippedWords === 0 && charGap <= MAX_ADJACENT_WORD_CHAR_GAP) ||
  (skippedWords === 1 && charGap <= MAX_SINGLE_TO_SINGLE_SKIP_ONE_GAP);

const canJumpSingleToMulti = (charGap: number, skippedWords: number): boolean =>
  (skippedWords === 0 && charGap <= MAX_ADJACENT_WORD_CHAR_GAP) ||
  (skippedWords <= 2 && charGap <= MAX_SINGLE_MIXED_SKIP_GAP);

const canJumpMultiToSingle = (charGap: number, skippedWords: number): boolean =>
  (skippedWords === 0 && charGap <= MAX_ADJACENT_WORD_CHAR_GAP) ||
  (skippedWords <= 1 && charGap <= MAX_SINGLE_MIXED_SKIP_GAP);

const canJumpToMidWord = (charGap: number, skippedWords: number): boolean =>
  (skippedWords === 0 && charGap <= MAX_MID_WORD_ZERO_SKIP_GAP) ||
  (skippedWords === 1 && charGap <= MAX_MID_WORD_ONE_SKIP_GAP);

const stateIndex = (posIdx: number, kind: number, anchor: 0 | 1): number =>
  posIdx * STATE_STRIDE + kind * 2 + anchor;

const relaxState = (
  dp: Float64Array,
  posIdx: number,
  kind: number,
  anchor: 0 | 1,
  score: number,
): void => {
  const idx = stateIndex(posIdx, kind, anchor);
  if (score > dp[idx]!) dp[idx] = score;
};

const findQueryPositions = (
  chars: readonly string[],
  queryChars: readonly string[],
): number[][] | null => {
  const m = queryChars.length;
  const n = chars.length;
  const positions: number[][] = [];
  let minTextIndex = 0;
  for (let q = 0; q < m; q += 1) {
    const target = queryChars[q]!;
    const hits: number[] = [];
    for (let t = minTextIndex; t <= n - (m - q); t += 1) {
      if (chars[t] === target) hits.push(t);
    }
    if (hits.length === 0) return null;
    positions.push(hits);
    minTextIndex = hits[0]! + 1;
  }
  return positions;
};

const initFirstQueryStep = (
  field: NormalizedField,
  firstPositions: readonly number[],
): Float64Array => {
  const dp = new Float64Array(firstPositions.length * STATE_STRIDE);
  dp.fill(NEG_INF);
  for (let p = 0; p < firstPositions.length; p += 1) {
    const t = firstPositions[p]!;
    const prefix = t === 0 ? PREFIX_START_BONUS : 0;
    const posCost = startPosPenalty(t);
    if (field.isBoundaryBefore[t]) {
      const anchor: 0 | 1 = field.isWordStart[t] ? 1 : 0;
      const startBonus = field.isWordStart[t] ? WORD_START_BONUS : SEPARATOR_BOUNDARY_BONUS;
      dp[stateIndex(p, KIND_SINGLE, anchor)] = startBonus + prefix - posCost;
    } else {
      dp[stateIndex(p, KIND_PENDING_MID_1, 0)] = MID_WORD_START_PENALTY - posCost;
    }
  }
  return dp;
};

type CurrPosition = {
  readonly idx: number;
  readonly boundary: boolean;
  readonly wordStart: boolean;
  readonly startBonus: number;
};

const bestNormalizedFuzzyScore = (
  field: NormalizedField,
  lastPositions: readonly number[],
  lastDp: Float64Array,
  queryLength: number,
): number | null => {
  let bestRaw = NEG_INF;
  for (let p = 0; p < lastPositions.length; p += 1) {
    const t = lastPositions[p]!;
    const endBonus = field.isBoundaryBefore[t + 1] ? END_BOUNDARY_BONUS : 0;
    const bestExitable = Math.max(
      lastDp[stateIndex(p, KIND_SINGLE, 1)]!,
      lastDp[stateIndex(p, KIND_MULTI_ANCHORED, 1)]!,
      lastDp[stateIndex(p, KIND_MULTI_MID, 1)]!,
    );
    if (bestExitable !== NEG_INF) {
      const total = bestExitable + endBonus;
      if (total > bestRaw) bestRaw = total;
    }
  }
  if (bestRaw === NEG_INF) return null;
  const normalized = bestRaw / queryLength;
  return normalized >= MIN_FUZZY_NORMALIZED_SCORE ? normalized : null;
};

const advanceFuzzyStep = (
  field: NormalizedField,
  prevPositions: readonly number[],
  currPositions: readonly number[],
  prevDp: Float64Array,
): Float64Array => {
  const currDp = new Float64Array(currPositions.length * STATE_STRIDE);
  currDp.fill(NEG_INF);

  const prevCount = prevPositions.length;
  const prevEndBonus = new Float64Array(prevCount);
  for (let pp = 0; pp < prevCount; pp += 1) {
    prevEndBonus[pp] = field.isBoundaryBefore[prevPositions[pp]! + 1] ? END_BOUNDARY_BONUS : 0;
  }

  const applyContinuation = (prevPosIdx: number, curr: CurrPosition): void => {
    for (const anchor of ANCHORS) {
      const nextAnchor: 0 | 1 = anchor === 1 || curr.wordStart ? 1 : 0;
      const anchoredPrev = Math.max(
        prevDp[stateIndex(prevPosIdx, KIND_SINGLE, anchor)]!,
        prevDp[stateIndex(prevPosIdx, KIND_PENDING_MULTI_ANCHORED, anchor)]!,
        prevDp[stateIndex(prevPosIdx, KIND_MULTI_ANCHORED, anchor)]!,
      );
      if (anchoredPrev !== NEG_INF) {
        relaxState(
          currDp,
          curr.idx,
          KIND_MULTI_ANCHORED,
          nextAnchor,
          anchoredPrev + CONTINUATION_BONUS,
        );
      }
      const midPrev = Math.max(
        prevDp[stateIndex(prevPosIdx, KIND_PENDING_MID_1, anchor)]!,
        prevDp[stateIndex(prevPosIdx, KIND_MULTI_MID, anchor)]!,
      );
      if (midPrev !== NEG_INF) {
        relaxState(currDp, curr.idx, KIND_MULTI_MID, nextAnchor, midPrev + CONTINUATION_BONUS);
      }
    }
  };

  const applyJump = (
    prevPosIdx: number,
    charGap: number,
    skippedWords: number,
    curr: CurrPosition,
  ): void => {
    const endBonus = prevEndBonus[prevPosIdx]!;
    const singleCost = endBonus - singleGapPenalty(charGap, skippedWords) + curr.startBonus;
    const multiCost = endBonus - cappedMultiGapPenalty(charGap, skippedWords) + curr.startBonus;

    for (const anchor of ANCHORS) {
      const nextAnchor: 0 | 1 = anchor === 1 || curr.wordStart ? 1 : 0;
      const singlePrev = prevDp[stateIndex(prevPosIdx, KIND_SINGLE, anchor)]!;
      const multiAnchoredPrev = prevDp[stateIndex(prevPosIdx, KIND_MULTI_ANCHORED, anchor)]!;
      const multiMidPrev = prevDp[stateIndex(prevPosIdx, KIND_MULTI_MID, anchor)]!;

      if (!curr.boundary) {
        if (!canJumpToMidWord(charGap, skippedWords)) continue;
        const bestExit = Math.max(singlePrev, multiAnchoredPrev, multiMidPrev);
        if (bestExit !== NEG_INF) {
          relaxState(currDp, curr.idx, KIND_PENDING_MID_1, nextAnchor, bestExit + singleCost);
        }
        continue;
      }

      if (singlePrev !== NEG_INF) {
        if (canJumpSingleToSingle(charGap, skippedWords)) {
          relaxState(currDp, curr.idx, KIND_SINGLE, nextAnchor, singlePrev + singleCost);
        }
        if (canJumpSingleToMulti(charGap, skippedWords)) {
          relaxState(
            currDp,
            curr.idx,
            KIND_PENDING_MULTI_ANCHORED,
            nextAnchor,
            singlePrev + singleCost,
          );
        }
      }

      if (multiAnchoredPrev !== NEG_INF) {
        relaxState(
          currDp,
          curr.idx,
          KIND_PENDING_MULTI_ANCHORED,
          nextAnchor,
          multiAnchoredPrev + multiCost,
        );
        if (canJumpMultiToSingle(charGap, skippedWords)) {
          relaxState(currDp, curr.idx, KIND_SINGLE, nextAnchor, multiAnchoredPrev + singleCost);
        }
      }

      if (multiMidPrev !== NEG_INF && canJumpMultiToSingle(charGap, skippedWords)) {
        relaxState(currDp, curr.idx, KIND_SINGLE, nextAnchor, multiMidPrev + singleCost);
        relaxState(
          currDp,
          curr.idx,
          KIND_PENDING_MULTI_ANCHORED,
          nextAnchor,
          multiMidPrev + singleCost,
        );
      }
    }
  };

  let adjPointer = 0;

  for (let cp = 0; cp < currPositions.length; cp += 1) {
    const t = currPositions[cp]!;
    const currWord = field.wordIndex[t]!;
    const boundary = field.isBoundaryBefore[t] === true;
    const wordStart = field.isWordStart[t] === true;
    const curr: CurrPosition = {
      idx: cp,
      boundary,
      wordStart,
      startBonus: wordStart
        ? WORD_START_BONUS
        : boundary
          ? SEPARATOR_BOUNDARY_BONUS
          : MID_WORD_START_PENALTY,
    };

    while (adjPointer < prevCount && prevPositions[adjPointer]! < t - 1) adjPointer += 1;
    if (adjPointer < prevCount && prevPositions[adjPointer] === t - 1) {
      applyContinuation(adjPointer, curr);
    }

    for (let pp = 0; pp < prevCount; pp += 1) {
      const pt = prevPositions[pp]!;
      if (pt > t - 2) break;
      const charGap = t - pt - 1;
      const skippedWords = Math.max(0, currWord - field.wordIndex[pt]! - 1);
      applyJump(pp, charGap, skippedWords, curr);
    }
  }

  return currDp;
};

/**
 * Bounded run-based fuzzy subsequence matcher.
 *
 * Returns a query-length-normalized score when an alignment meets all structural invariants and
 * exceeds the absolute quality floor, or null otherwise.
 */
export const scoreFuzzyInField = (
  field: PreparedField,
  queryChars: readonly string[],
): number | null => {
  const m = queryChars.length;
  if (m < 2 || m >= field.chars.length) return null;

  const positions = findQueryPositions(field.chars, queryChars);
  if (positions === null) return null;

  const normalized = ensureNormalized(field);
  let prevDp = initFirstQueryStep(normalized, positions[0]!);
  for (let q = 1; q < m; q += 1) {
    prevDp = advanceFuzzyStep(normalized, positions[q - 1]!, positions[q]!, prevDp);
  }
  return bestNormalizedFuzzyScore(normalized, positions[m - 1]!, prevDp, m);
};
