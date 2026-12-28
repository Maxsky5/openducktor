import {
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./context-menu";

afterEach(cleanup);

test("controlled ContextMenu mounts when opened and closes on view hide without remounting its trigger", () => {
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

  function Harness(): ReactElement {
    const [open, setOpen] = useState(true);
    return (
      <SessionViewVisibilityBusContext value={bus}>
        <ContextMenu open={open} onOpenChange={setOpen}>
          <ContextMenuTrigger asChild>
            <button type="button" data-testid="ctx-trigger">
              Tab trigger
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Close tab</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </SessionViewVisibilityBusContext>
    );
  }

  render(<Harness />);
  const triggerBefore = screen.getByTestId("ctx-trigger");
  expect(screen.getByText("Close tab")).toBeTruthy();

  act(() => {
    shown = false;
    for (const listener of hideListeners) listener();
  });

  expect(screen.queryByText("Close tab")).toBeNull();
  expect(screen.getByTestId("ctx-trigger")).toBe(triggerBefore);
});
