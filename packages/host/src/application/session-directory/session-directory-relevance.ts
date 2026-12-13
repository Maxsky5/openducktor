import {
  formatSessionId,
  type SessionDirectoryEntry,
  type SessionDirectorySearchContext,
  type SideChat,
} from "@openducktor/contracts";
import { scoreFuzzyInField } from "./session-directory-fuzzy-match";
import {
  bestDirectInField,
  type DirectOccurrence,
  foldCodePoints,
  hasWordCharacter,
  type PreparedField,
  prepareField,
} from "./session-directory-text-match";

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

/** Resolves the root workspace session ID for a workspace chat or any of its side chats. */
export const resolveWorkspaceFamilyRoot = (
  workspaceSessionId: string,
  sideChats: readonly SideChat[],
): string => {
  for (const child of sideChats) {
    if (child.kind === "workspace_session" && child.record.id === workspaceSessionId) {
      return child.parent.sessionId;
    }
  }
  return workspaceSessionId;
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

const EMPTY_QUERY_MATCH: DirectMatch = { matchClass: 0, fieldTier: 0, level: 0, position: 0 };

const bestDirectAcrossFields = (
  rawFields: readonly string[],
  queryChars: readonly string[],
  fieldTier: 0 | 1,
  preparedOut: PreparedField[],
): DirectMatch | null => {
  let best: DirectOccurrence | null = null;
  for (const raw of rawFields) {
    const prepared = prepareField(raw);
    preparedOut.push(prepared);
    const match = bestDirectInField(prepared, queryChars);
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
  fields: readonly PreparedField[],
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

const matchSource = (
  source: SearchableDirectorySource,
  queryChars: readonly string[],
  allowFuzzy: boolean,
): CandidateMatch | null => {
  const preparedPrimary: PreparedField[] = [];
  const primaryDirect = bestDirectAcrossFields(
    source.primaryFields,
    queryChars,
    0,
    preparedPrimary,
  );
  if (primaryDirect) return primaryDirect;

  const preparedSecondary: PreparedField[] = [];
  const secondaryDirect = bestDirectAcrossFields(
    source.secondaryFields,
    queryChars,
    1,
    preparedSecondary,
  );
  if (secondaryDirect) return secondaryDirect;

  if (!allowFuzzy) return null;

  return (
    bestFuzzyAcrossFields(preparedPrimary, queryChars, 0) ??
    bestFuzzyAcrossFields(preparedSecondary, queryChars, 1)
  );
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
  let maxFuzzyScore = 0;

  for (const source of sources) {
    if (isSelfSource(source, searchContext.workspaceId, selfSessionId)) continue;
    const match =
      trimmedQuery.length === 0 ? EMPTY_QUERY_MATCH : matchSource(source, queryChars, allowFuzzy);
    if (!match) continue;
    if (match.matchClass === 1 && match.score > maxFuzzyScore) {
      maxFuzzyScore = match.score;
    }
    ranked.push({
      entry: source.entry,
      scopeTier: scopeTierOf(source.entry, searchContext),
      match,
    });
  }

  const accepted =
    maxFuzzyScore > 0
      ? ranked.filter(
          (candidate) =>
            candidate.match.matchClass === 0 ||
            candidate.match.score >= maxFuzzyScore * RELATIVE_FUZZY_CUTOFF,
        )
      : ranked;

  return accepted.toSorted(compareRankedCandidates).map(({ entry }) => entry);
};
