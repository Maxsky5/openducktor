import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { useRef, type ReactElement } from "react";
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

const CONTROL_HEIGHT_PX = 44;
const ROW_HEIGHT_PX = 100;

/** A transcript with a control above its first row while the row window starts at that row. */
function WindowedTranscript({ rows }: { rows: AgentChatTranscriptRow[] }): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { windowStart, visibleRows, selectFirstRowWindow, prepareExpandOnPrepend } =
    useAgentChatRowWindow({
      rows,
      turnAnchors: [],
      displayedSessionKey: "session-1",
      shouldResetForTranscriptLoad: false,
      isFollowingLatestWindow: () => false,
      messagesContainerRef: containerRef,
    });
  return (
    <>
      <button type="button" onClick={selectFirstRowWindow}>
        Scroll to top
      </button>
      <div ref={containerRef}>
        {windowStart === 0 ? (
          <button type="button" onClick={prepareExpandOnPrepend}>
            Load earlier messages
          </button>
        ) : null}
        {visibleRows.map((row) => (
          <div key={row.key} data-row-key={row.key} />
        ))}
      </div>
    </>
  );
}

/** Lays out the rows under the control, as the browser does, because the test DOM has no layout. */
const layOutTranscript = () =>
  spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const container = this.parentElement;
    if (!container || this.dataset.rowKey === undefined) return new DOMRect(0, 0, 100, 600);
    const mounted = [...container.querySelectorAll<HTMLElement>("[data-row-key]")];
    const control = container.querySelector("button") ? CONTROL_HEIGHT_PX : 0;
    const top = control + mounted.indexOf(this) * ROW_HEIGHT_PX - container.scrollTop;
    return new DOMRect(0, top, 100, ROW_HEIGHT_PX);
  });

describe("useAgentChatRowWindow", () => {
  test("keeps the first row in place when earlier messages replace the control above it", () => {
    const layout = layOutTranscript();
    try {
      const page = (name: string) =>
        Array.from({ length: 30 }, (_, index) => makeTranscriptRow(`${name}-${index}`));
      const view = render(<WindowedTranscript rows={page("newest")} />);
      fireEvent.click(view.getByRole("button", { name: "Scroll to top" }));
      const readTop = () =>
        view.container.querySelector('[data-row-key="newest-0"]')?.getBoundingClientRect().top;
      const topBeforeRequest = readTop();
      expect(topBeforeRequest).toBe(CONTROL_HEIGHT_PX);

      fireEvent.click(view.getByRole("button", { name: "Load earlier messages" }));
      view.rerender(<WindowedTranscript rows={[...page("earlier"), ...page("newest")]} />);

      expect(view.queryByRole("button", { name: "Load earlier messages" })).toBeNull();
      expect(readTop()).toBe(topBeforeRequest);
    } finally {
      layout.mockRestore();
    }
  });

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
