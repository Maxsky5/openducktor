import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { TranscriptRowItem } from "./transcript-list-items";

/** A row that mounts later than this after it came shows at once. */
export const ARRIVAL_WINDOW_MS = 300;

/** The rows that came live, by row key, with the time that each came. */
export type TranscriptArrivals = ReadonlyMap<string, number>;

export const NO_ARRIVALS: TranscriptArrivals = new Map();

export type ArrivalTracker = {
  readonly rows: readonly AgentChatTranscriptRow[];
  readonly isWorking: boolean;
  readonly arrivals: TranscriptArrivals;
};

export type ArrivalInput = {
  rows: readonly AgentChatTranscriptRow[];
  /** True while the agent works, so new rows come live. */
  isWorking: boolean;
  /** True while the rows of the latest messages build. */
  isModelPending: boolean;
};

/** The rows that a transcript opens with never move in. */
export const startArrivals = ({ rows, isWorking }: ArrivalInput): ArrivalTracker => ({
  rows,
  isWorking,
  arrivals: NO_ARRIVALS,
});

/** The index after the last row of `previous` in `rows`, or null when that row is gone. */
const appendIndex = (
  previous: readonly AgentChatTranscriptRow[],
  rows: readonly AgentChatTranscriptRow[],
): number | null => {
  const lastKey = previous.at(-1)?.key;
  const index = lastKey === undefined ? -1 : rows.findLastIndex((row) => row.key === lastKey);
  return index === -1 ? null : index + 1;
};

/**
 * The new "Worked for" row of the turn that ends. It comes over the last row, which the
 * transcript has already.
 */
const newTurnDuration = (
  previous: readonly AgentChatTranscriptRow[],
  rows: readonly AgentChatTranscriptRow[],
  start: number,
): AgentChatTranscriptRow[] => {
  const row = rows[start - 2];
  return row?.kind === "turn_duration" &&
    row.key === `${rows[start - 1]?.key}:duration` &&
    row.key !== previous.at(-2)?.key
    ? [row]
    : [];
};

/**
 * Marks the rows that come after the last row while the agent works, and the "Worked for" row over it. The last row of a turn comes
 * with the end of the work, so the work before it counts too. Earlier pages, a row that takes the
 * place of another row, and rows that an idle session catches up with do not count.
 */
export const trackArrivals = (tracker: ArrivalTracker, input: ArrivalInput): ArrivalTracker => {
  const { rows, isWorking, isModelPending } = input;
  if (tracker.rows === rows && tracker.isWorking === isWorking) return tracker;
  const start =
    (isWorking || tracker.isWorking) && !isModelPending ? appendIndex(tracker.rows, rows) : null;
  const arrived =
    start === null ? [] : [...newTurnDuration(tracker.rows, rows, start), ...rows.slice(start)];
  if (arrived.length === 0) return { rows, isWorking, arrivals: tracker.arrivals };
  const now = Date.now();
  const recent = [...tracker.arrivals].filter(([, at]) => now - at < ARRIVAL_WINDOW_MS);
  const added = arrived.map((row) => [row.key, now] as const);
  return { rows, isWorking, arrivals: new Map([...recent, ...added]) };
};

/**
 * The key of the first row that an item shows. A message that splits into parts, a run that
 * grows, and a send that joins its reply keep it.
 */
export const arrivalKey = (item: TranscriptRowItem): string => {
  switch (item.kind) {
    case "message_part":
      return item.rowKey;
    case "tool_run":
      return item.runKey;
    case "agent_exchange":
      return item.send.key;
    default:
      return item.key;
  }
};

export const hasJustArrived = (arrivals: TranscriptArrivals, key: string): boolean => {
  const at = arrivals.get(key);
  return at !== undefined && Date.now() - at < ARRIVAL_WINDOW_MS;
};
