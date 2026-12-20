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

/** The saved sessions of a task that no runtime handoff replaced. */
const currentTaskSessions = <Record extends TaskSessionRecord>(records: readonly Record[]) => {
  const replaced = new Set(
    records.flatMap(
      (record) => record.handoff?.links.map((link) => nativeSessionKey(link.from)) ?? [],
    ),
  );
  return records.filter((record) => !replaced.has(nativeSessionKey(record)));
};

const latestStarted = <Record extends TaskSessionRecord>(records: readonly Record[]) => {
  let latest: Record | null = null;
  for (const record of records) if (!latest || isNewer(record, latest)) latest = record;
  return latest;
};

/** The current session of a task: the latest started session that no runtime handoff replaced. */
export const currentTaskSession = <Record extends TaskSessionRecord>(
  records: readonly Record[],
): Record | null => latestStarted(currentTaskSessions(records));

/**
 * The saved session that a Blocked task marks: its current session, unless a session that no
 * handoff replaced is active, because that session then shows the task. The host and the clients
 * use this choice, so they mark the same session.
 */
export const blockedTaskSession = <Record extends TaskSessionRecord>(
  records: readonly Record[],
  isActive: (record: Record) => boolean,
): Record | null => {
  const current = currentTaskSessions(records);
  return current.some(isActive) ? null : latestStarted(current);
};
