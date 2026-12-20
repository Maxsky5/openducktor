import { SessionNavigationTestProvider } from "./session-navigation.test-provider";
import { describe, expect, spyOn, test } from "bun:test";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SessionNavigationList } from "./session-navigation-list.test-view";
import { SessionNavigationRail } from "./session-navigation-rail";
import { navigationModel, workspaceSessionEntry } from "./session-navigation.test-support";

const moving = workspaceSessionEntry("moving");
const kept = workspaceSessionEntry("kept");
const runningMoving = { ...moving, status: { kind: "running" as const } };

const list = (model: ReturnType<typeof navigationModel>) => (
  <SessionNavigationTestProvider selection={{ entryKey: moving.key, visibleKey: moving.key }}>
    <SessionNavigationList model={model} onOpen={() => {}} onRetry={() => {}} />
  </SessionNavigationTestProvider>
);

const rowOf = (button: HTMLElement): HTMLElement => {
  const row = button.closest("li");
  if (!row) throw new Error("The session button has no row.");
  return row;
};

/** The rows of the session in the DOM, also the copies that leave. */
const copiesOf = (container: HTMLElement, name: string): HTMLElement[] =>
  Array.from(container.querySelectorAll("li")).filter((row) => row.textContent?.includes(name));

describe("Session navigation presence", () => {
  test.each([
    ["Expanded sidebar", SessionNavigationList],
    ["Collapsed sidebar", SessionNavigationRail],
  ] as const)(
    "%s keeps Needs you and Running mounted through loading and empty states",
    async (_mode, Component) => {
      const navigation = (model: ReturnType<typeof navigationModel>) => (
        <SessionNavigationTestProvider selection={{ entryKey: moving.key, visibleKey: moving.key }}>
          <Component model={model} onOpen={() => {}} onRetry={() => {}} />
        </SessionNavigationTestProvider>
      );
      const view = render(navigation(navigationModel({}, { isLoading: true })));
      const needsYou = screen.getByRole("region", { name: "Needs you" });
      const running = screen.getByRole("region", { name: "Running" });
      expect(within(needsYou).getByText("0")).toBeTruthy();
      expect(within(running).getByText("0")).toBeTruthy();

      view.rerender(navigation(navigationModel({ running: [runningMoving] })));
      expect(within(running).getByRole("button", { name: /Chat moving/ })).toBeTruthy();
      expect(within(running).getByText("1")).toBeTruthy();

      view.rerender(
        navigation(navigationModel({ needs_you: [{ ...moving, attention: ["question"] }] })),
      );
      expect(within(needsYou).getByRole("button", { name: /Chat moving/ })).toBeTruthy();
      expect(within(needsYou).getByText("1")).toBeTruthy();
      expect(within(running).getByText("0")).toBeTruthy();

      view.rerender(navigation(navigationModel({})));
      await waitFor(() => expect(view.container.querySelectorAll("li")).toHaveLength(0));
      expect(screen.getByRole("region", { name: "Needs you" })).toBe(needsYou);
      expect(screen.getByRole("region", { name: "Running" })).toBe(running);
      expect(within(needsYou).getByText("0")).toBeTruthy();
      expect(within(running).getByText("0")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
    },
  );

  test.each([true, false])(
    "closes the card of a removed session, sibling retained: %p",
    async (retainSibling) => {
      const view = render(
        list(navigationModel({ recent: retainSibling ? [moving, kept] : [moving] })),
      );
      const button = screen.getByRole("button", { name: /Chat moving/ });
      fireEvent.focus(button);
      const card = await waitFor(() => {
        const content = document.querySelector('[data-slot="popover-content"]');
        if (!content) throw new Error("The session details card is not open.");
        return content;
      });

      view.rerender(list(navigationModel({ recent: retainSibling ? [kept] : [] })));

      expect(screen.queryByRole("button", { name: /Chat moving/ })).toBeNull();
      expect(card.isConnected && card.getAttribute("data-state") !== "closed").toBe(false);
      if (retainSibling) expect(screen.getByLabelText("1 session").textContent).toBe("1");
    },
  );

  test("a section move shows the row in its new group at once and keeps the empty source header", () => {
    const view = render(list(navigationModel({ running: [runningMoving], recent: [kept] })));
    const source = screen.getByRole("region", { name: "Running" });
    const sourceRow = rowOf(within(source).getByRole("button", { name: /Chat moving/ }));

    view.rerender(list(navigationModel({ recent: [moving, kept] })));

    const destination = screen.getByRole("region", { name: "Recent" });
    const movedRow = rowOf(within(destination).getByRole("button", { name: /Chat moving/ }));
    // The old row leaves at once, so only the moving row shows.
    expect(copiesOf(view.container, "Chat moving")).toEqual([movedRow]);
    expect(view.container.contains(sourceRow)).toBe(false);
    expect(screen.getByRole("region", { name: "Running" })).toBe(source);
    expect(within(source).getByLabelText("0 sessions").textContent).toBe("0");
  });

  test("a session that changes its group back during a move shows one live row in that group", () => {
    const view = render(list(navigationModel({ running: [runningMoving], recent: [kept] })));

    view.rerender(list(navigationModel({ recent: [moving, kept] })));
    view.rerender(list(navigationModel({ running: [runningMoving], recent: [kept] })));

    const running = screen.getByRole("region", { name: "Running" });
    const liveRow = rowOf(within(running).getByRole("button", { name: /Chat moving/ }));
    expect(screen.getAllByRole("button", { name: /Chat moving/ })).toHaveLength(1);
    expect(copiesOf(view.container, "Chat moving")).toEqual([liveRow]);
    expect(liveRow.hasAttribute("inert")).toBe(false);
  });

  test("the last row of a group that leaves moves out with one copy in each list", async () => {
    const errors = spyOn(console, "error");
    try {
      const view = render(list(navigationModel({ running: [kept], recent: [moving] })));

      view.rerender(
        list(
          navigationModel({ needs_you: [{ ...moving, attention: ["question"] }], running: [kept] }),
        ),
      );

      const needsYou = screen.getByRole("region", { name: "Needs you" });
      expect(within(needsYou).getByRole("button", { name: /Chat moving/ })).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /Chat moving/ })).toHaveLength(1);
      await waitFor(() => expect(screen.queryByRole("region", { name: "Recent" })).toBeNull());
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});
