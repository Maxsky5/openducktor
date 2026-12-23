import {
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
} from "@openducktor/contracts";
import { readOdtToolName } from "@openducktor/frontend-core/sessions/messages/odt-tool-call";
import { readSessionSendId } from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import {
  groupToolRuns,
  type ToolRun,
  type ToolRunClassifier,
  type ToolRunRow,
  type ToolRunSegment,
  type ToolRunSummary,
} from "@openducktor/frontend-core/sessions/transcript/tool-runs";
import type { MessagePartItem } from "./transcript-message-parts";

/**
 * The end of the transcript that a list starts at. A list measures the rows that it mounts and
 * estimates the others, so only the start of a list has an exact place. The `latest` list is
 * inverted: it starts at the latest message, at the bottom of the screen. The `first` list starts
 * at the first message, at the top.
 */
export type TranscriptListKind = "latest" | "first";

/**
 * The space under the latest message. In the `latest` list it is the first item, so while the
 * reader is at the latest message, the list keeps it in place: new rows and a growing reply push
 * the rows above up, and the latest message stays in view.
 */
type BottomEdgeItem = { readonly kind: "bottom_edge"; readonly key: string };

/**
 * The space or the notice above the first message. The cell reads the notice from
 * `TranscriptNoticeContext`, so a new notice changes no item of the list.
 */
type TopEdgeItem = { readonly kind: "top_edge"; readonly key: string };

/**
 * A run of consecutive tool run calls, as the desktop tool run: a header for two or more calls,
 * and one line per call. The run is one item, so a fold only changes the height of its cell, and
 * the list keeps the rows in view in place.
 */
export type ToolRunListItem = ToolRunSummary & {
  readonly kind: "tool_run";
  readonly key: string;
  /** The key of the first row of the run, which keys its fold. */
  readonly runKey: string;
  readonly rows: readonly ToolRunRow[];
  /** All the calls of the run ended and another row follows it, so it can fold by itself. */
  readonly settled: boolean;
};

type MessageRow = Extract<AgentChatTranscriptRow, { kind: "message" }>;

/**
 * A message that this agent sent to another agent and the wait that follows it for its reply, as
 * the desktop `AgentExchangeItem`. The two calls show as one conversation.
 */
export type AgentExchangeListItem = {
  readonly kind: "agent_exchange";
  readonly key: string;
  readonly send: MessageRow;
  readonly wait: MessageRow;
};

/** An item that shows rows of the transcript. */
export type TranscriptRowItem =
  | AgentChatTranscriptRow
  | MessagePartItem
  | ToolRunListItem
  | AgentExchangeListItem;

export type TranscriptListItem = TranscriptRowItem | BottomEdgeItem | TopEdgeItem;

/** The items of a list, and where each transcript row is in it. */
export type TranscriptListItems = {
  readonly items: readonly TranscriptListItem[];
  /** The transcript index of the row of each item. An edge takes the row next to it. */
  readonly rowOfItem: readonly number[];
  /** The index of the item that shows the top of each transcript row. */
  readonly topItemOfRow: readonly number[];
};

/** The parts of a long answer or reasoning row, or null for a row that shows whole. */
export type MessagePartsOf = (row: AgentChatTranscriptRow) => readonly MessagePartItem[] | null;

// A tool run keeps its object while its calls do not change, so the list keeps its item, and a
// streamed change renders only the runs that changed.
const runItems = new WeakMap<ToolRun, ToolRunListItem>();

const runItem = (run: ToolRun, followed: boolean): ToolRunListItem => {
  const settled = followed && run.summary.activeCount === 0;
  const known = runItems.get(run);
  if (known?.settled === settled) return known;
  const item: ToolRunListItem = {
    kind: "tool_run",
    key: `${run.runKey}:tool-run`,
    runKey: run.runKey,
    rows: run.rows,
    settled,
    ...run.summary,
  };
  runItems.set(run, item);
  return item;
};

/** The send ID of a session tool call of this kind that did not fail, or null for other rows. */
const readExchangeSendId = (
  row: AgentChatTranscriptRow | undefined,
  tool: typeof ODT_SEND_SESSION_MESSAGE_TOOL_NAME | typeof ODT_WAIT_SESSION_REPLY_TOOL_NAME,
): string | null => {
  if (row?.kind !== "message") return null;
  const meta = row.message.meta;
  if (meta?.kind !== "tool" || meta.status === "error" || meta.denial) return null;
  return readOdtToolName(meta.tool) === tool ? readSessionSendId(meta) : null;
};

// An exchange keeps its item while its two rows do not change, so the list keeps its cell.
const exchangeItems = new WeakMap<MessageRow, AgentExchangeListItem>();

const exchangeItem = (send: MessageRow, wait: MessageRow): AgentExchangeListItem => {
  const known = exchangeItems.get(send);
  if (known?.wait === wait) return known;
  const item: AgentExchangeListItem = {
    kind: "agent_exchange",
    key: `${send.key}:agent-exchange`,
    send,
    wait,
  };
  exchangeItems.set(send, item);
  return item;
};

/** A part of the list: a segment of the transcript, or an exchange of two rows at `index`. */
type ListSegment =
  | ToolRunSegment
  | { kind: "agent_exchange"; item: AgentExchangeListItem; index: number };

/**
 * Joins a send to another agent and the wait that directly follows it for the same message into
 * one segment, as the desktop `joinAgentExchanges`.
 */
const joinAgentExchanges = (segments: readonly ToolRunSegment[]): ListSegment[] => {
  const joined: ListSegment[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const next = segments[index + 1];
    if (segment.kind === "row" && next?.kind === "row") {
      const sendId = readExchangeSendId(segment.row, ODT_SEND_SESSION_MESSAGE_TOOL_NAME);
      if (
        sendId !== null &&
        segment.row.kind === "message" &&
        next.row.kind === "message" &&
        readExchangeSendId(next.row, ODT_WAIT_SESSION_REPLY_TOOL_NAME) === sendId
      ) {
        const item = exchangeItem(segment.row, next.row);
        joined.push({ kind: "agent_exchange", item, index: segment.index });
        index += 1;
        continue;
      }
    }
    joined.push(segment);
  }
  return joined;
};

const BOTTOM_EDGE: BottomEdgeItem = { kind: "bottom_edge", key: "transcript:bottom-edge" };
const TOP_EDGE: TopEdgeItem = { kind: "top_edge", key: "transcript:top-edge" };

type CachedTranscriptList = {
  readonly kind: TranscriptListKind;
  readonly rows: readonly AgentChatTranscriptRow[];
  readonly partsOf: MessagePartsOf;
  readonly classify: ToolRunClassifier;
  readonly lastPartCount: number;
  readonly result: TranscriptListItems;
};

const isNonToolMessageRow = (row: AgentChatTranscriptRow): boolean =>
  row.kind === "message" && row.message.meta?.kind !== "tool";

const patchStreamingTail = (
  previous: CachedTranscriptList | null,
  kind: TranscriptListKind,
  rows: readonly AgentChatTranscriptRow[],
  partsOf: MessagePartsOf,
  classify: ToolRunClassifier,
): CachedTranscriptList | null => {
  if (
    !previous ||
    previous.kind !== kind ||
    previous.partsOf !== partsOf ||
    previous.classify !== classify
  ) {
    return null;
  }
  if (previous.rows === rows) return previous;
  const lastIndex = rows.length - 1;
  if (lastIndex < 0 || rows.length !== previous.rows.length) return null;
  const prevLast = previous.rows[lastIndex];
  const nextLast = rows[lastIndex];
  if (
    !prevLast ||
    !nextLast ||
    prevLast === nextLast ||
    !isNonToolMessageRow(prevLast) ||
    !isNonToolMessageRow(nextLast)
  ) {
    return null;
  }
  for (let index = 0; index < lastIndex; index += 1) {
    if (rows[index] !== previous.rows[index]) return null;
  }
  const nextParts = partsOf(nextLast);
  const nextCount = nextParts === null ? 1 : nextParts.length;
  if (nextCount !== previous.lastPartCount) return null;
  const items = previous.result.items.slice();
  if (nextParts === null) {
    items[kind === "latest" ? 1 : items.length - 2] = nextLast;
  } else if (kind === "latest") {
    for (let part = 0; part < nextCount; part += 1) {
      items[1 + (nextCount - 1 - part)] = nextParts[part]!;
    }
  } else {
    const base = items.length - 1 - nextCount;
    for (let part = 0; part < nextCount; part += 1) {
      items[base + part] = nextParts[part]!;
    }
  }
  return {
    kind,
    rows,
    partsOf,
    classify,
    lastPartCount: nextCount,
    result: {
      items,
      rowOfItem: previous.result.rowOfItem,
      topItemOfRow: previous.result.topItemOfRow,
    },
  };
};

const buildTranscriptListEntry = (
  kind: TranscriptListKind,
  rows: readonly AgentChatTranscriptRow[],
  partsOf: MessagePartsOf,
  classify: ToolRunClassifier,
): CachedTranscriptList => {
  const lastRow = Math.max(0, rows.length - 1);
  let lastPartCount = 0;
  const items: TranscriptListItem[] = [];
  const rowOfItem: number[] = [];
  const topItemOfRow = Array.from({ length: rows.length }, () => 0);
  const add = (item: TranscriptListItem, rowIndex: number): void => {
    items.push(item);
    rowOfItem.push(rowIndex);
  };
  const addRow = (rowIndex: number): void => {
    const row = rows[rowIndex];
    if (row === undefined) return;
    const start = items.length;
    const parts = partsOf(row);
    if (rowIndex === lastRow) lastPartCount = parts === null ? 1 : parts.length;
    if (parts === null) {
      add(row, rowIndex);
    } else if (kind === "latest") {
      for (let index = parts.length - 1; index >= 0; index -= 1) add(parts[index]!, rowIndex);
    } else {
      for (const part of parts) add(part, rowIndex);
    }
    // The top of a row is its first part, which the inverted list adds last.
    topItemOfRow[rowIndex] = kind === "latest" ? items.length - 1 : start;
  };
  // Adds a run of tool run calls that starts at `start` as one item.
  const addToolRun = (start: number, run: ToolRun): void => {
    add(runItem(run, start + run.rows.length < rows.length), start);
    for (let index = start; index < start + run.rows.length; index += 1) {
      topItemOfRow[index] = items.length - 1;
    }
  };
  // Adds a send and the wait that follows it, which start at `start`, as one item.
  const addExchange = (start: number, item: AgentExchangeListItem): void => {
    add(item, start);
    topItemOfRow[start] = items.length - 1;
    topItemOfRow[start + 1] = items.length - 1;
  };
  // Each row alone, a run of consecutive tool run rows, or an exchange between agents.
  const segments = joinAgentExchanges(groupToolRuns(rows, classify));
  const addSegments = (ordered: typeof segments): void => {
    for (const segment of ordered) {
      if (segment.kind === "tool_run") addToolRun(segment.index, segment.run);
      else if (segment.kind === "agent_exchange") addExchange(segment.index, segment.item);
      else addRow(segment.index);
    }
  };
  if (kind === "latest") {
    add(BOTTOM_EDGE, lastRow);
    addSegments(segments.toReversed());
    add(TOP_EDGE, 0);
  } else {
    add(TOP_EDGE, 0);
    addSegments(segments);
    add(BOTTOM_EDGE, lastRow);
  }
  return {
    kind,
    rows,
    partsOf,
    classify,
    lastPartCount,
    result: { items, rowOfItem, topItemOfRow },
  };
};

/**
 * The items of a list in its content order, with an edge item at each end. A long answer or
 * reasoning text shows as its parts. Consecutive tool run calls show as one item, but an edit, a
 * web search, or a tool call alone shows as the other tool rows. A send to another agent and the
 * wait that directly follows it for the same message show as one item. The inverted
 * list shows its items from the bottom of the screen, so it takes the rows and the parts of each
 * message in reverse order.
 */
export const transcriptListItems = (
  kind: TranscriptListKind,
  rows: readonly AgentChatTranscriptRow[],
  partsOf: MessagePartsOf,
  classify: ToolRunClassifier,
): TranscriptListItems => buildTranscriptListEntry(kind, rows, partsOf, classify).result;

/**
 * Per-list builder that patches single-row streaming tail updates without rebuilding index arrays
 * or sharing global state across mounted transcripts.
 */
export const createTranscriptListBuilder = () => {
  let previous: CachedTranscriptList | null = null;
  return (
    kind: TranscriptListKind,
    rows: readonly AgentChatTranscriptRow[],
    partsOf: MessagePartsOf,
    classify: ToolRunClassifier,
  ): TranscriptListItems => {
    const next =
      patchStreamingTail(previous, kind, rows, partsOf, classify) ??
      buildTranscriptListEntry(kind, rows, partsOf, classify);
    previous = next;
    return next.result;
  };
};

/**
 * The transcript index of the row at the top of the screen, from the list indices in view, or
 * null when no row is in view. Both lists show the rows in transcript order from the top of the
 * screen, so it is the lowest row in view.
 */
export const topRowIndex = (
  list: TranscriptListItems,
  visibleListIndices: readonly number[],
): number | null => {
  if (list.topItemOfRow.length === 0) return null;
  let top: number | null = null;
  for (const index of visibleListIndices) {
    const row = list.rowOfItem[index];
    if (row !== undefined && (top === null || row < top)) top = row;
  }
  return top;
};
