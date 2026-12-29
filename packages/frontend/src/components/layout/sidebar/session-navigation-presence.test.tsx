import { SessionNavigationTestProvider } from "./session-navigation.test-provider";
import { describe, expect, test } from "bun:test";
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
      const card = await screen.findByRole("dialog");

      view.rerender(list(navigationModel({ recent: retainSibling ? [kept] : [] })));

      expect(screen.queryByRole("button", { name: /Chat moving/ })).toBeNull();
      expect(card.isConnected && card.getAttribute("data-state") !== "closed").toBe(false);
      if (retainSibling) expect(screen.getByLabelText("1 session").textContent).toBe("1");
    },
  );
});
