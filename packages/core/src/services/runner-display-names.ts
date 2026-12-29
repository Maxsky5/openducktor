import type { RunnersListResult } from "@openducktor/contracts";

/** Keep editable names separate from labels for machines with identical names. */
export function runnersForDisplay(list: RunnersListResult) {
  const counts = new Map<string, number>();
  for (const { displayName } of list.runners)
    counts.set(displayName, (counts.get(displayName) ?? 0) + 1);
  return {
    ...list,
    runners: list.runners.map((row) => ({
      ...row,
      registeredName: row.displayName,
      displayName:
        counts.get(row.displayName) !== 1
          ? `${row.displayName} (${row.runnerId.slice(0, 8)})`
          : row.displayName,
    })),
  };
}

export type DisplayRunner = ReturnType<typeof runnersForDisplay>["runners"][number];
