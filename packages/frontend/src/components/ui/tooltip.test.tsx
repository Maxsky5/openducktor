import {
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { expect, jest, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

setupTestingLibraryFakeTimers();

test.each([
  { group: "one provider", nested: false },
  { group: "nested providers with equal settings", nested: true },
])(
  "waits 80ms for the first tooltip and opens the next one at once in $group",
  async ({ nested }) => {
    const secondTooltip = (
      <Tooltip>
        <TooltipTrigger>Close terminal</TooltipTrigger>
        <TooltipContent>Close this terminal</TooltipContent>
      </Tooltip>
    );
    render(
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>New terminal</TooltipTrigger>
          <TooltipContent>Open a new terminal</TooltipContent>
        </Tooltip>
        {nested ? <TooltipProvider>{secondTooltip}</TooltipProvider> : secondTooltip}
      </TooltipProvider>,
    );

    const firstTrigger = screen.getByRole("button", { name: "New terminal" });
    await act(async () => {
      fireEvent.pointerMove(firstTrigger, { pointerType: "mouse" });
      jest.advanceTimersByTime(79);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.getByRole("tooltip").textContent).toBe("Open a new terminal");

    await act(async () => fireEvent.pointerLeave(firstTrigger, { pointerType: "mouse" }));
    // Move outside the hover area between the trigger and tooltip before entering the next one.
    await act(async () => fireEvent.pointerMove(document, { clientX: 500, clientY: 500 }));
    await act(async () =>
      fireEvent.pointerMove(screen.getByRole("button", { name: "Close terminal" }), {
        pointerType: "mouse",
      }),
    );
    expect(screen.getByRole("tooltip").textContent).toBe("Close this terminal");
  },
);

test("bare nested TooltipProvider inherits the parent provider delay instead of overriding it", async () => {
  render(
    <TooltipProvider delayDuration={120}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>Copy ID</TooltipTrigger>
          <TooltipContent>Copy task ID</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </TooltipProvider>,
  );

  const trigger = screen.getByRole("button", { name: "Copy ID" });
  await act(async () => {
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    jest.advanceTimersByTime(119);
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
  await act(async () => jest.advanceTimersByTime(1));
  expect(screen.getByRole("tooltip").textContent).toBe("Copy task ID");
});

test("ignores pending hover timer opens after the enclosing session view hides", async () => {
  let shown = true;
  const hideListeners = new Set<() => void>();
  const bus: SessionViewVisibilityBus = {
    isShown: () => shown,
    hideVersion: () => (shown ? 0 : 1),
    subscribeHide: (listener) => {
      hideListeners.add(listener);
      return () => hideListeners.delete(listener);
    },
    subscribeShow: () => () => {},
  };
  render(
    <SessionViewVisibilityBusContext value={bus}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>Open file</TooltipTrigger>
          <TooltipContent>Open selected file</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </SessionViewVisibilityBusContext>,
  );

  const trigger = screen.getByRole("button", { name: "Open file" });
  await act(async () => {
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    jest.advanceTimersByTime(40);
    shown = false;
    for (const listener of hideListeners) listener();
    jest.advanceTimersByTime(100);
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("opens on a click when its trigger has `openOnClick`, and stays closed without it", async () => {
  render(
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger openOnClick>Issues</TooltipTrigger>
        <TooltipContent>Builder error</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger>Copy</TooltipTrigger>
        <TooltipContent>Copy the ID</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(screen.queryByRole("tooltip")).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Issues" })));
  expect(screen.getByRole("tooltip").textContent).toBe("Builder error");
});
