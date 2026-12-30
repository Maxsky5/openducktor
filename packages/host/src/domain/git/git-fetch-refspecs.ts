/**
 * Matches a single Git refspec pattern (literal or with one `*` wildcard) against `value`.
 * Returns the matched wildcard substring (or `""` for an exact match), or null if it does not match.
 */
const matchRefspecPattern = (pattern: string, value: string): string | null => {
  const star = pattern.indexOf("*");
  if (star < 0) {
    return pattern === value ? "" : null;
  }
  // Git refspecs allow at most one wildcard `*` on each side.
  if (pattern.indexOf("*", star + 1) >= 0) {
    return null;
  }
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (
    value.length < prefix.length + suffix.length ||
    !value.startsWith(prefix) ||
    !value.endsWith(suffix)
  ) {
    return null;
  }
  return value.slice(prefix.length, value.length - suffix.length);
};

/** Parses a positive `<src>:<dst>` fetch refspec, or returns null when invalid or excluded. */
const parsePositiveFetchRefspec = (
  raw: string,
): { srcPattern: string; dstPattern: string; hasStar: boolean } | null => {
  const spec = raw.trim();
  if (!spec || spec.startsWith("^")) {
    return null;
  }
  const body = spec.startsWith("+") ? spec.slice(1) : spec;
  const colon = body.indexOf(":");
  if (colon <= 0 || body.indexOf(":", colon + 1) >= 0) {
    return null;
  }
  const srcPattern = body.slice(0, colon);
  const dstPattern = body.slice(colon + 1);
  if (!dstPattern) {
    return null;
  }
  const srcHasStar = srcPattern.includes("*");
  const dstHasStar = dstPattern.includes("*");
  if (srcHasStar !== dstHasStar) {
    return null;
  }
  return { srcPattern, dstPattern, hasStar: srcHasStar };
};

/** Maps `sourceRef` through one positive `<src>:<dst>` fetch refspec, or returns null. */
const mapPositiveFetchRefspec = (spec: string, sourceRef: string): string | null => {
  const parsed = parsePositiveFetchRefspec(spec);
  if (!parsed) {
    return null;
  }
  const matched = matchRefspecPattern(parsed.srcPattern, sourceRef);
  if (matched === null) {
    return null;
  }
  return parsed.hasStar ? parsed.dstPattern.replace("*", () => matched) : parsed.dstPattern;
};

/**
 * Resolves the remote source ref that `remote.<remote>.fetch` maps into `trackingRef`, or null
 * when no positive refspec writes to `trackingRef`. Prefers an exact literal destination match over
 * a wildcard mapping.
 */
export const resolveRemoteFetchSourceRef = (
  refspecs: readonly string[],
  trackingRef: string,
): string | null => {
  let wildcardMatch: string | null = null;
  for (const raw of refspecs) {
    const parsed = parsePositiveFetchRefspec(raw);
    if (!parsed) continue;
    const matched = matchRefspecPattern(parsed.dstPattern, trackingRef);
    if (matched === null) continue;
    const source = parsed.hasStar
      ? parsed.srcPattern.replace("*", () => matched)
      : parsed.srcPattern;
    const normalized = source.startsWith("refs/") ? source : `refs/heads/${source}`;
    if (!parsed.hasStar) {
      return normalized;
    }
    if (wildcardMatch === null) {
      wildcardMatch = normalized;
    }
  }
  return wildcardMatch;
};

/**
 * True when `remote.<remote>.fetch` refspecs map `sourceRef` to `trackingRef` and no negative
 * refspec (`^...`) excludes either ref.
 */
export const remoteFetchRefspecsCoverMapping = (
  refspecs: readonly string[],
  sourceRef: string,
  trackingRef: string,
): boolean => {
  for (const raw of refspecs) {
    const spec = raw.trim();
    if (!spec.startsWith("^")) continue;
    const excluded = spec.slice(1);
    if (
      matchRefspecPattern(excluded, sourceRef) !== null ||
      matchRefspecPattern(excluded, trackingRef) !== null
    ) {
      return false;
    }
  }

  for (const raw of refspecs) {
    if (mapPositiveFetchRefspec(raw, sourceRef) === trackingRef) {
      return true;
    }
  }

  return false;
};

/**
 * True when a positive `remote.<remote>.fetch` refspec maps `refs/heads/<branch>` to
 * `refs/remotes/<remote>/<branch>`. Ignores negative (`^...`) fetch exclusions because Git still
 * resolves `@{upstream}` through the positive mapping.
 */
export const remoteFetchRefspecsMapBranch = (
  refspecs: readonly string[],
  remote: string,
  branch: string,
): boolean => {
  const sourceRef = `refs/heads/${branch}`;
  const trackingRef = `refs/remotes/${remote}/${branch}`;
  return refspecs.some((raw) => mapPositiveFetchRefspec(raw, sourceRef) === trackingRef);
};

/** Returns the branch name under `refs/remotes/<remote>/`, or null when outside that prefix. */
export const extractRemoteTrackingBranchName = (
  remote: string,
  reference: string,
): string | null => {
  const prefix = `refs/remotes/${remote}/`;
  return reference.startsWith(prefix) && reference.length > prefix.length
    ? reference.slice(prefix.length)
    : null;
};
