import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { NO_TOOL_RUNS } from "@openducktor/frontend-core/sessions/transcript/tool-runs";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import {
  ARRIVAL_WINDOW_MS,
  arrivalKey,
  hasJustArrived,
  startArrivals,
  trackArrivals,
} from "./transcript-arrivals";
import { transcriptListItems } from "./transcript-list-items";

const NOW = 1_000_000;
beforeEach(() => void setSystemTime(NOW));
afterEach(() => void setSystemTime());

const rowsOf = (...keys: string[]): AgentChatTranscriptRow[] =>
  keys.map((key) => ({ kind: "turn_duration", key, durationMs: 1 }));
const live = (rows: readonly AgentChatTranscriptRow[]) => ({
  rows,
  isWorking: true,
  isModelPending: false,
});
const idle = (rows: readonly AgentChatTranscriptRow[]) => ({ ...live(rows), isWorking: false });

test("marks the rows that come after the last row while the agent works", () => {
  const opened = startArrivals(live(rowsOf("a", "b")));
  const { arrivals } = trackArrivals(opened, live(rowsOf("a", "b", "c", "d")));
  expect([...arrivals.keys()]).toEqual(["c", "d"]);
  expect(hasJustArrived(arrivals, "c")).toBe(true);
  expect(hasJustArrived(arrivals, "b")).toBe(false);
});

test("marks the last row of a turn, which comes with the end of the work", () => {
  const opened = startArrivals(live(rowsOf("a")));
  expect(trackArrivals(opened, idle(rowsOf("a", "b"))).arrivals.has("b")).toBe(true);
});

test("marks the turn duration that comes over the last answer", () => {
  const opened = startArrivals(live(rowsOf("question", "answer")));
  const ended = idle(rowsOf("question", "answer:duration", "answer"));
  const tracked = trackArrivals(opened, ended);
  expect([...tracked.arrivals.keys()]).toEqual(["answer:duration"]);
  // The duration of an earlier turn stays still.
  const next = trackArrivals(tracked, live([...ended.rows, ...rowsOf("next")]));
  expect(next.arrivals.has("next")).toBe(true);
  const reopened = startArrivals(live(ended.rows));
  expect([
    ...trackArrivals(reopened, live([...ended.rows, ...rowsOf("next")])).arrivals.keys(),
  ]).toEqual(["next"]);
});

test("marks no row that a session opens with", () => {
  const rows = rowsOf("a", "b");
  const opened = startArrivals(live(rows));
  expect(opened.arrivals.size).toBe(0);
  expect(trackArrivals(opened, live(rows))).toBe(opened);
});

test.each([
  ["an earlier page", live(rowsOf("x", "y", "a", "b"))],
  ["an earlier page with a turn", live(rowsOf("y:duration", "y", "a", "b"))],
  ["a row that changes in place", live(rowsOf("a", "b"))],
  ["a row that takes the place of the last row", live(rowsOf("a", "c"))],
  ["rows of a model that still builds", { ...live(rowsOf("a", "b", "c")), isModelPending: true }],
])("does not mark %s", (_label, next) => {
  expect(trackArrivals(startArrivals(live(rowsOf("a", "b"))), next).arrivals.size).toBe(0);
});

test("does not mark rows that an idle session catches up with", () => {
  const opened = startArrivals(idle(rowsOf("a")));
  expect(trackArrivals(opened, idle(rowsOf("a", "b"))).arrivals.size).toBe(0);
});

test("shows rows at once that a held list shows after the arrival window", () => {
  const opened = startArrivals(live(rowsOf("a")));
  const held = trackArrivals(opened, live(rowsOf("a", "b")));
  setSystemTime(NOW + ARRIVAL_WINDOW_MS);
  expect(hasJustArrived(held.arrivals, "b")).toBe(false);
  const next = trackArrivals(held, live(rowsOf("a", "b", "c")));
  expect([...next.arrivals.keys()]).toEqual(["c"]);
});

test("keeps one key for a message that splits into parts and for a send that joins its reply", () => {
  const message = {
    kind: "message" as const,
    key: "long",
    message: buildMessage("assistant", "text"),
  };
  const parts = (row: AgentChatTranscriptRow) =>
    [0, 10].map((start) => ({
      kind: "message_part" as const,
      key: `${row.key}:${start}`,
      rowKey: row.key,
      look: "answer" as const,
      messageId: "long",
      chunk: { start, text: "" },
      previous: null,
      message: null,
    }));
  const keys = transcriptListItems("first", [message], parts, NO_TOOL_RUNS).items.flatMap((item) =>
    item.kind === "top_edge" || item.kind === "bottom_edge" ? [] : [arrivalKey(item)],
  );
  expect(keys).toEqual([arrivalKey(message), arrivalKey(message)]);
  expect(
    arrivalKey({ kind: "agent_exchange", key: "x:agent-exchange", send: message, wait: message }),
  ).toBe(arrivalKey(message));
});
