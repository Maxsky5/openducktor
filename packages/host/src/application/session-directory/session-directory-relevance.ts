import {
  formatSessionId,
  type SessionDirectoryEntry,
  type SessionDirectorySearchContext,
} from "@openducktor/contracts";
import {
  bestDirectInField,
  type DirectOccurrence,
  foldCodePoints,
  foldText,
  hasWordCharacter,
  type NormalizedField,
  normalizeField,
  scoreFuzzyInField,
} from "./session-directory-text-match";

export { foldText };

const NEG_INF = Number.NEGATIVE_INFINITY;
const RELATIVE_FUZZY_CUTOFF = 0.55;

export type SearchableDirectorySource = {
  readonly entry: SessionDirectoryEntry;
  readonly memberIds: readonly string[];
  readonly primaryFields: readonly string[];
  readonly secondaryFields: readonly string[];
};

export type RelevanceSearchContext = {
  readonly workspaceId: string;
  readonly context?: SessionDirectorySearchContext | undefined;
  readonly workspaceFamilyRootId?: string | undefined;
};

type DirectMatch = {
  readonly matchClass: 0;
  readonly fieldTier: 0 | 1;
  readonly level: number;
  readonly position: number;
};

type FuzzyMatch = {
  readonly matchClass: 1;
  readonly fieldTier: 0 | 1;
  readonly score: number;
};

type CandidateMatch = DirectMatch | FuzzyMatch;

const bestDirectAcrossFields = (
  fields: readonly NormalizedField[],
  queryChars: readonly string[],
  fieldTier: 0 | 1,
): DirectMatch | null => {
  let best: DirectOccurrence | null = null;
  for (const field of fields) {
    const match = bestDirectInField(field, queryChars);
    if (!match) continue;
    if (
      best === null ||
      match.level < best.level ||
      (match.level === best.level && match.position < best.position)
    ) {
      best = match;
      if (best.level === 0) break;
    }
  }
  return best === null ? null : { matchClass: 0, fieldTier, ...best };
};

const bestFuzzyAcrossFields = (
  fields: readonly NormalizedField[],
  queryChars: readonly string[],
  fieldTier: 0 | 1,
): FuzzyMatch | null => {
  let bestScore: number | null = null;
  for (const field of fields) {
    const score = scoreFuzzyInField(field, queryChars);
    if (score !== null && (bestScore === null || score > bestScore)) {
      bestScore = score;
    }
  }
  return bestScore === null ? null : { matchClass: 1, fieldTier, score: bestScore };
};

const selfSessionIdOf = (context: SessionDirectorySearchContext | undefined): string | null => {
  if (!context) return null;
  if (context.kind === "workspace") {
    return formatSessionId({ kind: "workspace", workspaceSessionId: context.workspaceSessionId });
  }
  if (context.externalSessionId === undefined) return null;
  return formatSessionId({
    kind: "task",
    taskId: context.taskId,
    externalSessionId: context.externalSessionId,
  });
};

const isSelfSource = (
  source: SearchableDirectorySource,
  workspaceId: string,
  selfSessionId: string | null,
): boolean => {
  if (selfSessionId === null || source.entry.address.workspaceId !== workspaceId) return false;
  return source.entry.sessionId === selfSessionId || source.memberIds.includes(selfSessionId);
};

const scopeTierOf = (
  entry: SessionDirectoryEntry,
  searchContext: RelevanceSearchContext,
): 0 | 1 | 2 => {
  if (entry.address.workspaceId !== searchContext.workspaceId) return 2;
  const { context } = searchContext;
  if (!context) return 1;
  if (context.kind === "task") {
    return entry.taskId === context.taskId ? 0 : 1;
  }
  const familyRootId = searchContext.workspaceFamilyRootId ?? context.workspaceSessionId;
  const inFamily =
    (entry.address.kind === "workspace" && entry.address.workspaceSessionId === familyRootId) ||
    (entry.sideChat?.parent.kind === "workspace" &&
      entry.sideChat.parent.workspaceSessionId === familyRootId);
  return inFamily ? 0 : 1;
};

type RankedCandidate = {
  readonly entry: SessionDirectoryEntry;
  readonly scopeTier: 0 | 1 | 2;
  readonly match: CandidateMatch;
};

const compareMatches = (left: CandidateMatch, right: CandidateMatch): number => {
  if (left.matchClass === 0 && right.matchClass === 0) {
    return left.level - right.level || left.position - right.position;
  }
  if (left.matchClass === 1 && right.matchClass === 1) {
    return right.score - left.score;
  }
  return left.matchClass - right.matchClass;
};

const compareRankedCandidates = (left: RankedCandidate, right: RankedCandidate): number =>
  left.match.matchClass - right.match.matchClass ||
  left.scopeTier - right.scopeTier ||
  left.match.fieldTier - right.match.fieldTier ||
  compareMatches(left.match, right.match) ||
  right.entry.lastActivityAt.localeCompare(left.entry.lastActivityAt) ||
  left.entry.address.workspaceId.localeCompare(right.entry.address.workspaceId) ||
  left.entry.sessionId.localeCompare(right.entry.sessionId);

/**
 * Excludes the active composer session, evaluates direct and bounded fuzzy matches across primary
 * and secondary fields, prunes weak fuzzy outliers relative to the strongest non-self fuzzy match,
 * and sorts by the 6-level autocomplete precedence order.
 */
export const rankSessionDirectorySources = (
  sources: readonly SearchableDirectorySource[],
  rawQuery: string,
  searchContext: RelevanceSearchContext,
): SessionDirectoryEntry[] => {
  const selfSessionId = selfSessionIdOf(searchContext.context);
  const trimmedQuery = rawQuery.trim();
  const queryChars = foldCodePoints(trimmedQuery);
  if (trimmedQuery.length > 0 && queryChars.length === 0) return [];
  const allowFuzzy = queryChars.length >= 2 && hasWordCharacter(queryChars);

  const ranked: RankedCandidate[] = [];
  let maxFuzzyScore = NEG_INF;

  for (const source of sources) {
    if (isSelfSource(source, searchContext.workspaceId, selfSessionId)) continue;
    const scopeTier = scopeTierOf(source.entry, searchContext);

    if (trimmedQuery.length === 0) {
      ranked.push({
        entry: source.entry,
        scopeTier,
        match: { matchClass: 0, fieldTier: 0, level: 0, position: 0 },
      });
      continue;
    }

    const primaryFields = source.primaryFields.map(normalizeField);
    const primaryDirect = bestDirectAcrossFields(primaryFields, queryChars, 0);
    if (primaryDirect) {
      ranked.push({ entry: source.entry, scopeTier, match: primaryDirect });
      continue;
    }

    const secondaryFields = source.secondaryFields.map(normalizeField);
    const secondaryDirect = bestDirectAcrossFields(secondaryFields, queryChars, 1);
    if (secondaryDirect) {
      ranked.push({ entry: source.entry, scopeTier, match: secondaryDirect });
      continue;
    }

    if (!allowFuzzy) continue;

    const primaryFuzzy = bestFuzzyAcrossFields(primaryFields, queryChars, 0);
    if (primaryFuzzy) {
      if (primaryFuzzy.score > maxFuzzyScore) maxFuzzyScore = primaryFuzzy.score;
      ranked.push({ entry: source.entry, scopeTier, match: primaryFuzzy });
      continue;
    }

    const secondaryFuzzy = bestFuzzyAcrossFields(secondaryFields, queryChars, 1);
    if (secondaryFuzzy) {
      if (secondaryFuzzy.score > maxFuzzyScore) maxFuzzyScore = secondaryFuzzy.score;
      ranked.push({ entry: source.entry, scopeTier, match: secondaryFuzzy });
    }
  }

  const fuzzyCutoff = maxFuzzyScore > 0 ? maxFuzzyScore * RELATIVE_FUZZY_CUTOFF : NEG_INF;
  const accepted =
    fuzzyCutoff > 0
      ? ranked.filter(
          (candidate) => candidate.match.matchClass === 0 || candidate.match.score >= fuzzyCutoff,
        )
      : ranked;

  return accepted.toSorted(compareRankedCandidates).map(({ entry }) => entry);
};
