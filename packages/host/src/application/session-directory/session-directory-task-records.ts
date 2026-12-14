import type { AgentSessionRecord } from "@openducktor/contracts";
import { sessionSendTargetKey } from "./session-send-tracker";

export type ActiveTaskRecord = {
  readonly record: AgentSessionRecord;
  readonly earlierSessionIds: readonly string[];
};

/** The records that end a handoff chain, each with the earlier members that it replaced. */
export const activeTaskRecords = (records: readonly AgentSessionRecord[]): ActiveTaskRecord[] => {
  const earlier = new Set<string>();
  const membersOfActive = new Map<string, string[]>();
  for (const record of records) {
    const links = record.handoff?.links ?? [];
    const last = links.at(-1);
    if (!last) continue;
    for (const { runnerId, from } of links)
      earlier.add(sessionSendTargetKey({ ...from, runnerId }));
    const activeKey = sessionSendTargetKey({ ...last.to, runnerId: last.runnerId });
    membersOfActive.set(activeKey, [
      ...(membersOfActive.get(activeKey) ?? []),
      ...links.map(({ from }) => from.externalSessionId),
    ]);
  }
  return records.flatMap((record) => {
    const key = sessionSendTargetKey(record);
    return earlier.has(key) ? [] : [{ record, earlierSessionIds: membersOfActive.get(key) ?? [] }];
  });
};

/**
 * 1-based chronological sequence number per role across all task session records (including
 * earlier handoff members), matching the numbering used by the desktop and mobile task lists.
 */
export const roleSessionNumbers = (records: readonly AgentSessionRecord[]): Map<string, number> => {
  const counts = new Map<string, number>();
  const numbers = new Map<string, number>();
  const chronological = records.toSorted((a, b) => {
    const startDiff = Date.parse(a.startedAt) - Date.parse(b.startedAt);
    if (startDiff !== 0) return startDiff;
    const leftKey = sessionSendTargetKey(a);
    const rightKey = sessionSendTargetKey(b);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  for (const record of chronological) {
    const next = (counts.get(record.role) ?? 0) + 1;
    counts.set(record.role, next);
    numbers.set(sessionSendTargetKey(record), next);
  }
  return numbers;
};
