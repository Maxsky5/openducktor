import { describe, expect, test } from "bun:test";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { isPureTranscriptPrepend } from "./transcript-follow";
import { mergePrependedHeldRows } from "./transcript-shown-rows";

const makeRow = (id: string): AgentChatTranscriptRow => ({
  key: `row:${id}`,
  kind: "message",
  message: {
    id,
    role: "user",
    content: id,
    timestamp: "2026-12-20T08:00:00.000Z",
    meta: { kind: "user", state: "read" },
  },
});

describe("mergePrependedHeldRows", () => {
  test("returns the exact held reference when only bottom rows append while scrolled up", () => {
    const held = [makeRow("m-3"), makeRow("m-4")];
    const nextRows = [...held, makeRow("m-5")];
    expect(mergePrependedHeldRows(held, nextRows)).toBe(held);
  });

  test("prepends newly loaded earlier pages while keeping newly streamed tail rows frozen", () => {
    const r1 = makeRow("m-1");
    const r2 = makeRow("m-2");
    const r3 = makeRow("m-3");
    const r4 = makeRow("m-4");
    const r5 = makeRow("m-5");
    const held = [r3, r4];
    const nextRows = [r1, r2, r3, r4, r5];
    const merged = mergePrependedHeldRows(held, nextRows);
    expect(merged.map((row) => row.key)).toEqual(["row:m-1", "row:m-2", "row:m-3", "row:m-4"]);
  });

  test("supports multiple sequential earlier page prepends", () => {
    const rows = ["m-0", "m-1", "m-2", "m-3", "m-4"].map(makeRow);
    const heldPage1 = rows.slice(3);
    const afterPage2 = mergePrependedHeldRows(heldPage1, rows.slice(1));
    expect(afterPage2.map((row) => row.key)).toEqual(["row:m-1", "row:m-2", "row:m-3", "row:m-4"]);
    const afterPage3 = mergePrependedHeldRows(afterPage2, rows);
    expect(afterPage3.map((row) => row.key)).toEqual([
      "row:m-0",
      "row:m-1",
      "row:m-2",
      "row:m-3",
      "row:m-4",
    ]);
  });

  test("handles pinned leading system prompts and merged top boundary rows without dropping earlier pages", () => {
    const sys = makeRow("system-prompt");
    const r1 = makeRow("m-1");
    const r2 = makeRow("m-2");
    const r3 = makeRow("m-3");
    const r4 = makeRow("m-4");
    const r5 = makeRow("m-5");

    // Pinned system prompt stays at index 0 while earlier rows insert after it.
    const withPinnedSystem = mergePrependedHeldRows([sys, r3, r4], [sys, r1, r2, r3, r4, r5]);
    expect(withPinnedSystem.map((row) => row.key)).toEqual([
      "row:system-prompt",
      "row:m-1",
      "row:m-2",
      "row:m-3",
      "row:m-4",
    ]);

    // Top boundary row merged into a wider tool run with a new key while r4 stays anchored.
    const mergedBoundary = makeRow("merged-run");
    const withMergedTop = mergePrependedHeldRows([r3, r4], [r1, mergedBoundary, r4, r5]);
    expect(withMergedTop.map((row) => row.key)).toEqual(["row:m-1", "row:merged-run", "row:m-4"]);
  });
});

describe("isPureTranscriptPrepend", () => {
  test("returns true for pure earlier-page prepends and false for tail appends or live updates", () => {
    const r1 = makeRow("m-1");
    const r2 = makeRow("m-2");
    const r3 = makeRow("m-3");
    const r4 = makeRow("m-4");
    const r5 = makeRow("m-5");

    expect(isPureTranscriptPrepend([r3, r4], [r1, r2, r3, r4])).toBe(true);
    expect(isPureTranscriptPrepend([r3, r4], [r1, makeRow("merged"), r4])).toBe(true);
    // Tail append or streaming mutation must be treated as new activity.
    expect(isPureTranscriptPrepend([r3, r4], [r3, r4, r5])).toBe(false);
    expect(isPureTranscriptPrepend([r3, r4], [r1, r2, r3, r4, r5])).toBe(false);
    expect(isPureTranscriptPrepend([r3, r4], [r3, { ...r4 }])).toBe(false);
  });
});
