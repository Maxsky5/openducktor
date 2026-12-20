import { afterEach, describe, expect, test } from "bun:test";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useAgentChatRowWindow } from "./use-agent-chat-row-window";

afterEach(cleanup);

const makeTranscriptRow = (id: string): AgentChatTranscriptRow => ({
  key: id,
  kind: "message",
  message: {
    id,
    role: "user",
    content: id,
    timestamp: "2026-12-20T08:00:00.000Z",
    meta: { kind: "user", state: "read" },
  },
});

describe("useAgentChatRowWindow", () => {
  test("mounts prepended earlier rows immediately when anchored at windowStart === 0 near top", async () => {
    const container = document.createElement("div");
    Object.defineProperty(container, "scrollTop", { value: 0, writable: true });
    const containerRef = { current: container };
    const initialRows = Array.from({ length: 30 }, (_, index) =>
      makeTranscriptRow(`page1-${index}`),
    );
    const { result, rerender } = renderHook(
      ({ rows }: { rows: AgentChatTranscriptRow[] }) =>
        useAgentChatRowWindow({
          rows,
          turnAnchors: [],
          displayedSessionKey: "session-1",
          shouldResetForTranscriptLoad: false,
          isFollowingLatestWindow: () => false,
          messagesContainerRef: containerRef,
        }),
      { initialProps: { rows: initialRows } },
    );

    // Move to the top of page 1 (windowStart === 0, anchored).
    act(() => {
      result.current.selectFirstRowWindow();
    });
    await waitFor(() => expect(result.current.windowStart).toBe(0));
    expect(result.current.visibleRows[0]?.key).toBe("page1-0");

    // Prepend 25 earlier rows before page1-0: window must immediately expand into the prepended
    // rows instead of hiding all 25 rows above scrollTop = 0.
    const earlierRows = Array.from({ length: 25 }, (_, index) =>
      makeTranscriptRow(`page0-${index}`),
    );
    rerender({ rows: [...earlierRows, ...initialRows] });

    await waitFor(() => expect(result.current.windowStart).toBeLessThan(25));
    expect(result.current.visibleRows.some((row) => row.key.startsWith("page0-"))).toBe(true);
    expect(result.current.visibleRows.some((row) => row.key === "page1-0")).toBe(true);
  });
});
