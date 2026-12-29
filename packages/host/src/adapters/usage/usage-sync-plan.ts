import type { UsageSourceRow } from "./usage-index-sources";
import { type DiskSource, isInsideAny, usageSourceWork } from "./usage-source-discovery";
import type { UsageParseJob } from "./usage-worker-protocol";

/** The stored sources that leave the index, and the sources to parse, largest first. */
export type UsageSyncPlan = {
  removeIds: number[];
  jobs: UsageParseJob[];
};

/** The OpenCode database is one long job. */
const weightOf = (source: DiskSource): number =>
  source.format === "opencode" ? Number.POSITIVE_INFINITY : usageSourceWork(source);

const sameFingerprint = (source: DiskSource, stored: UsageSourceRow): boolean =>
  source.fingerprint.size === stored.fingerprint.size &&
  source.fingerprint.modifiedAtMs === stored.fingerprint.modifiedAtMs &&
  source.fingerprint.fileId === stored.fingerprint.fileId;

/**
 * Decides what a read changes in the index. It parses each source that is new or changed, and
 * removes each stored source that left the disk. Only the files of the selected sources
 * count: the others wait for a read that includes them.
 */
export const planUsageSync = ({
  sourceIds,
  onDisk,
  unreadablePaths,
  stored,
  sinceMs,
}: {
  sourceIds: readonly string[];
  onDisk: readonly DiskSource[];
  /** Folders and files that the host could not read. Their stored sources stay. */
  unreadablePaths: readonly string[];
  stored: readonly UsageSourceRow[];
  /** The start instant of the range, or null for all history. */
  sinceMs: number | null;
}): UsageSyncPlan => {
  const selected = stored.filter((row) => sourceIds.includes(row.usageSourceId));
  const diskPaths = new Set(onDisk.map((source) => source.path));
  const storedByPath = new Map(selected.map((row) => [row.path, row]));
  const jobs: UsageSyncPlan["jobs"] = [];
  // The largest sources start first, so no long job runs alone at the end.
  for (const source of onDisk.toSorted((left, right) => weightOf(right) - weightOf(left))) {
    const previous = storedByPath.get(source.path);
    // A source that the host could not read is read again at each check.
    if (
      previous &&
      previous.usageSourceId === source.usageSourceId &&
      !previous.unreadable &&
      sameFingerprint(source, previous)
    )
      continue;
    // A log changes with its last record, so an older change holds no activity of the range.
    // A database changes in any row.
    if (
      source.format !== "opencode" &&
      sinceMs !== null &&
      source.fingerprint.modifiedAtMs < sinceMs
    )
      continue;
    jobs.push({
      ...source,
      previous: previous
        ? {
            fingerprint: previous.fingerprint,
            resume: previous.resume,
            parserState: previous.parserState,
            unreadable: previous.unreadable,
          }
        : null,
    });
  }
  return {
    removeIds: selected
      .filter((row) => !diskPaths.has(row.path) && !isInsideAny(row.path, unreadablePaths))
      .map((row) => row.id),
    jobs,
  };
};
