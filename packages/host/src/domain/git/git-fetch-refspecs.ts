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

/** Maps `sourceRef` through one positive `<src>:<dst>` fetch refspec, or returns null. */
const mapPositiveFetchRefspec = (spec: string, sourceRef: string): string | null => {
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
  const matched = matchRefspecPattern(srcPattern, sourceRef);
  if (matched === null) {
    return null;
  }
  return dstHasStar ? dstPattern.replace("*", () => matched) : dstPattern;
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
    const spec = raw.trim();
    if (!spec || spec.startsWith("^")) continue;
    if (mapPositiveFetchRefspec(spec, sourceRef) === trackingRef) {
      return true;
    }
  }

  return false;
};

/**
 * True when `remote.<remote>.fetch` refspecs map `refs/heads/<branch>` to
 * `refs/remotes/<remote>/<branch>` and no negative refspec (`^...`) excludes that ref.
 */
export const remoteFetchRefspecsCoverBranch = (
  refspecs: readonly string[],
  remote: string,
  branch: string,
): boolean =>
  remoteFetchRefspecsCoverMapping(
    refspecs,
    `refs/heads/${branch}`,
    `refs/remotes/${remote}/${branch}`,
  );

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
