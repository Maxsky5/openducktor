import {
  sessionDirectoryContextSessionId,
  type SessionDirectoryEntry,
  type SessionDirectorySearchContext,
  type SideChat,
} from "@openducktor/contracts";
import { scoreFuzzyInField } from "./session-directory-fuzzy-match";
import type { DirectorySource } from "./session-directory-service";
import {
  bestDirectInField,
  type DirectOccurrence,
  foldCodePoints,
  hasWordCharacter,
  type PreparedField,
  prepareField,
} from "./session-directory-text-match";

const RELATIVE_FUZZY_CUTOFF = 0.55;

export type RelevanceSearchContext = {
  readonly workspaceId: string;
  readonly context?: SessionDirectorySearchContext | undefined;
  readonly workspaceSideChats?: readonly SideChat[] | undefined;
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

type SourceMatch = {
  readonly match: CandidateMatch;
  readonly secondaryFields?: readonly PreparedField[];
};

const EMPTY_QUERY_MATCH: SourceMatch = {
  match: { matchClass: 0, fieldTier: 0, level: 0, position: 0 },
};

const resolveWorkspaceFamilyRoot = (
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

const fieldsOfSource = (source: DirectorySource) => {
  const { entry } = source;
  if (entry.kind === "workspace") {
    return {
      primary: [entry.displayName],
      secondary: entry.sideChat ? [entry.sideChat.parentTitle] : [],
    };
  }
  const role = entry.role;
  const roleLabel = entry.roleLabel;
  const roleFields =
    role === undefined
      ? []
      : roleLabel === undefined || roleLabel === role
        ? [role]
        : [roleLabel, role];
  const taskIdFields = entry.taskId === undefined ? [] : [entry.taskId];
  if (entry.sideChat) {
    return {
      primary: [entry.displayName, ...taskIdFields],
      secondary: [...roleFields, entry.sideChat.parentTitle],
    };
  }
  const roleNumberField =
    roleLabel !== undefined && entry.roleSessionNumber !== undefined
      ? [`${roleLabel} #${entry.roleSessionNumber}`]
      : [];
  return {
    primary:
      source.taskTitle === undefined
        ? [entry.displayName, ...roleNumberField, ...taskIdFields]
        : [source.taskTitle, entry.displayName, ...roleNumberField, ...taskIdFields],
    secondary: roleFields,
  };
};

const bestDirectAcrossFields = (
  fields: readonly PreparedField[],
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
  source: DirectorySource,
  queryChars: readonly string[],
  allowFuzzy: boolean,
): SourceMatch | null => {
  const { primary, secondary } = fieldsOfSource(source);
  const preparedPrimary = primary.map(prepareField);
  const primaryDirect = bestDirectAcrossFields(preparedPrimary, queryChars, 0);
  if (primaryDirect) return { match: primaryDirect };

  const preparedSecondary = secondary.map(prepareField);
  const secondaryDirect = bestDirectAcrossFields(preparedSecondary, queryChars, 1);
  if (secondaryDirect) return { match: secondaryDirect };

  if (!allowFuzzy) return null;

  const primaryFuzzy = bestFuzzyAcrossFields(preparedPrimary, queryChars, 0);
  if (primaryFuzzy) {
    return { match: primaryFuzzy, secondaryFields: preparedSecondary };
  }

  const secondaryFuzzy = bestFuzzyAcrossFields(preparedSecondary, queryChars, 1);
  return secondaryFuzzy ? { match: secondaryFuzzy } : null;
};

const isSelfSource = (
  source: DirectorySource,
  workspaceId: string,
  selfSessionId: string | null,
): boolean => {
  if (selfSessionId === null || source.entry.address.workspaceId !== workspaceId) return false;
  return source.entry.sessionId === selfSessionId || source.memberIds.includes(selfSessionId);
};

const scopeTierOf = (
  entry: SessionDirectoryEntry,
  workspaceId: string,
  context: SessionDirectorySearchContext | undefined,
  workspaceFamilyRootId: string | undefined,
): 0 | 1 | 2 => {
  if (entry.address.workspaceId !== workspaceId) return 2;
  if (!context) return 1;
  if (context.kind === "task") {
    return entry.taskId === context.taskId ? 0 : 1;
  }
  const familyRootId = workspaceFamilyRootId ?? context.workspaceSessionId;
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
  readonly secondaryFields?: readonly PreparedField[];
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
  sources: readonly DirectorySource[],
  rawQuery: string,
  searchContext: RelevanceSearchContext,
): SessionDirectoryEntry[] => {
  const selfSessionId = sessionDirectoryContextSessionId(searchContext.context);
  const workspaceFamilyRootId =
    searchContext.context?.kind === "workspace"
      ? resolveWorkspaceFamilyRoot(
          searchContext.context.workspaceSessionId,
          searchContext.workspaceSideChats ?? [],
        )
      : undefined;
  const trimmedQuery = rawQuery.trim();
  const queryChars = foldCodePoints(trimmedQuery);
  if (trimmedQuery.length > 0 && queryChars.length === 0) return [];
  const allowFuzzy = queryChars.length >= 2 && hasWordCharacter(queryChars);

  const ranked: RankedCandidate[] = [];
  let maxFuzzyScore = 0;

  for (const source of sources) {
    if (isSelfSource(source, searchContext.workspaceId, selfSessionId)) continue;
    const matched =
      trimmedQuery.length === 0 ? EMPTY_QUERY_MATCH : matchSource(source, queryChars, allowFuzzy);
    if (!matched) continue;
    if (matched.match.matchClass === 1 && matched.match.score > maxFuzzyScore) {
      maxFuzzyScore = matched.match.score;
    }
    ranked.push({
      entry: source.entry,
      scopeTier: scopeTierOf(
        source.entry,
        searchContext.workspaceId,
        searchContext.context,
        workspaceFamilyRootId,
      ),
      match: matched.match,
      ...(matched.secondaryFields && { secondaryFields: matched.secondaryFields }),
    });
  }

  let accepted: RankedCandidate[];
  if (maxFuzzyScore > 0) {
    const fuzzyCutoff = maxFuzzyScore * RELATIVE_FUZZY_CUTOFF;
    accepted = [];
    for (const candidate of ranked) {
      if (candidate.match.matchClass === 0 || candidate.match.score >= fuzzyCutoff) {
        accepted.push(candidate);
        continue;
      }
      if (candidate.secondaryFields) {
        const fallback = bestFuzzyAcrossFields(candidate.secondaryFields, queryChars, 1);
        if (fallback && fallback.score >= fuzzyCutoff) {
          accepted.push({ ...candidate, match: fallback });
        }
      }
    }
  } else {
    accepted = ranked;
  }

  const hasContext = searchContext.context !== undefined;
  return accepted
    .toSorted(compareRankedCandidates)
    .map(({ entry, scopeTier }) =>
      hasContext && scopeTier === 0 ? { ...entry, inCurrentContext: true } : entry,
    );
};
