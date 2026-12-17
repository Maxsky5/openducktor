import type { AgentSessionRecord } from "@openducktor/contracts";
import { trimTrailingPathSeparators } from "@openducktor/path-support";

type TaskSessionRecord = Pick<
  AgentSessionRecord,
  "externalSessionId" | "runtimeKind" | "workingDirectory" | "startedAt" | "handoff"
>;
type NativeSession = Pick<
  AgentSessionRecord,
  "externalSessionId" | "runtimeKind" | "workingDirectory"
>;

const nativeSessionKey = ({ externalSessionId, runtimeKind, workingDirectory }: NativeSession) =>
  JSON.stringify([
    runtimeKind,
    externalSessionId,
    trimTrailingPathSeparators(workingDirectory.trim()),
  ]);

const isNewer = (record: TaskSessionRecord, current: TaskSessionRecord): boolean => {
  const difference = Date.parse(record.startedAt) - Date.parse(current.startedAt);
  return (
    difference > 0 || (difference === 0 && nativeSessionKey(record) < nativeSessionKey(current))
  );
};

/**
 * The saved session that a Blocked task marks: the latest started session that no runtime
 * handoff replaced. A task that has an active session marks none, because that session shows the
 * task. The host and every client use this choice, so they mark the same session.
 */
export const blockedTaskSession = <Record extends TaskSessionRecord>(
  records: readonly Record[],
  isActive: (record: Record) => boolean,
): Record | null => {
  const replaced = new Set(
    records.flatMap(
      (record) => record.handoff?.links.map((link) => nativeSessionKey(link.from)) ?? [],
    ),
  );
  const current = records.filter((record) => !replaced.has(nativeSessionKey(record)));
  if (current.some(isActive)) return null;
  let latest: Record | null = null;
  for (const record of current) if (!latest || isNewer(record, latest)) latest = record;
  return latest;
};
