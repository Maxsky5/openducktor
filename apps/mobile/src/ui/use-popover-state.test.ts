import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { ActionMenuItem } from "./action-menu-item";
import { useActionSubmenu } from "./use-action-submenu";
import { usePopoverState } from "./use-popover-state";

const renderMenu = (nativeModal: boolean) =>
  renderHook((ownerKey: string) => usePopoverState<string>({ ownerKey, nativeModal }), {
    initialProps: "chat0",
  });

describe("popover in a recycled session row", () => {
  for (const nativeModal of [false, true]) {
    const platform = nativeModal ? "iOS" : "Android";
    test(`${platform} discards the old choices and accepts a selection from the new session`, () => {
      const { result, rerender } = renderMenu(nativeModal);
      const selections: string[] = [];
      act(() => result.current.begin().open("snooze choices"));
      const previous = result.current.view;
      rerender("chat0");
      expect(result.current.view.placement).toBe("snooze choices");

      rerender("chat13");
      expect(result.current.view.placement).toBeNull();
      expect(result.current.view.mounted).toBe(false);

      act(() => result.current.begin().open("new choices"));
      act(() => previous.close(() => selections.push("stale choice")));
      expect(result.current.view.closing).toBe(false);
      expect(selections).toEqual([]);

      act(() => result.current.view.close(() => selections.push("chat13")));
      if (nativeModal) {
        expect(selections).toEqual([]);
        act(() => result.current.view.hide());
        expect(result.current.view.mounted).toBe(true);
        act(() => result.current.view.dismissed());
      }
      expect(selections).toEqual(["chat13"]);
    });
  }

  test("a late measurement cannot reopen the menu after a cell is reused", async () => {
    const { result, rerender } = renderMenu(true);
    const pending = await act(result.current.begin);
    rerender("chat13");
    rerender("chat0");
    act(() => pending.open("old choices"));
    expect(result.current.view.placement).toBeNull();
  });
});

describe("live changes to a submenu", () => {
  const snooze = {
    id: "snooze",
    title: "Snooze",
    command: true,
    submenu: { title: "Snooze", items: () => [{ id: "custom", title: "Custom" }] },
  };
  type MenuProps = { items: readonly ActionMenuItem[]; offline: boolean; ownerKey?: string };
  const initialProps: MenuProps = { items: [snooze], offline: false };
  const renderChoices = (nativeModal: boolean) => {
    const { result, rerender } = renderHook(
      ({ items, offline, ownerKey = "chat" }) => {
        const { begin, active, cancel, view } = usePopoverState<string>({ ownerKey, nativeModal });
        const menu = useActionSubmenu({
          items,
          commandsBlocked: offline,
          active,
          cancel,
        });
        return { begin, view, ...menu };
      },
      { initialProps },
    );
    const openChoices = (placement: string): void => {
      act(() => {
        result.current.openSubmenu("snooze");
        result.current.begin().open(placement);
      });
    };
    return { result, rerender, openChoices };
  };

  test.each([false, true])("releases choices after dismissal (native modal: %s)", (nativeModal) => {
    const { result, openChoices } = renderChoices(nativeModal);
    openChoices("choices");
    act(() => result.current.view.close());
    act(() => result.current.view.hide());
    if (nativeModal) {
      expect(result.current.submenu?.id).toBe("snooze");
      act(result.current.view.dismissed);
    }
    expect(result.current.submenu).toBeNull();
  });

  test("a recycled row drops choices even if the next session can snooze", () => {
    const { result, rerender } = renderChoices(false);
    act(() => {
      result.current.openSubmenu("snooze");
      result.current.begin();
    });
    expect(result.current.submenu?.id).toBe("snooze");
    expect(result.current.view.mounted).toBe(false);
    rerender({ ...initialProps, ownerKey: "another-chat" });
    expect(result.current.submenu).toBeNull();
  });

  test.each([
    { reason: "needs input", items: [{ ...snooze, disabled: true }], offline: false },
    { reason: "already snoozed", items: [{ id: "wake", title: "Wake" }], offline: false },
    { reason: "offline", items: [snooze], offline: true },
  ])("closes stale choices on the same row when $reason", ({ items, offline }) => {
    const { result, rerender } = renderChoices(false);
    act(() => result.current.begin().open("menu"));
    act(() => {
      result.current.openSubmenu("snooze");
    });
    expect(result.current.submenu?.items).toEqual([{ id: "custom", title: "Custom" }]);
    const previous = result.current.view;
    rerender({ items, offline });
    expect(result.current.view.placement).toBeNull();
    const selections: string[] = [];
    act(() => previous.close(() => selections.push("custom")));
    expect(selections).toEqual([]);
  });

  test("a connection loss cancels a swipe that is still measuring its row", async () => {
    const { result, rerender } = renderChoices(false);
    const pending = await act(() => {
      result.current.openSubmenu("snooze");
      return result.current.begin();
    });
    rerender({ ...initialProps, offline: true });
    rerender(initialProps);
    act(() => pending.open("old choices"));
    expect(result.current.view.placement).toBeNull();
  });

  test("keeps the offered wake time across a refresh and updates the main menu after Back", () => {
    const { result, rerender, openChoices } = renderChoices(false);
    const timed = (wakeAt: number) => ({
      ...snooze,
      submenu: { title: "Snooze", items: () => [{ id: `snooze:${wakeAt}`, title: "1 Hour" }] },
    });
    rerender({ items: [timed(3600000)], offline: false });
    openChoices("menu");
    rerender({ items: [timed(3660000)], offline: false });
    expect(result.current.submenu?.items[0]?.id).toBe("snooze:3600000");
    act(result.current.back);
    rerender({ items: [{ id: "wake", title: "Wake" }], offline: false });
    expect(result.current.view.placement).toBe("menu");
  });

  test("cancels a custom time sheet waiting for iOS dismissal", () => {
    const { result, rerender, openChoices } = renderChoices(true);
    const selections: string[] = [];
    openChoices("choices");
    act(() => result.current.view.close(() => selections.push("custom")));
    act(() => result.current.view.hide());
    const { dismissed } = result.current.view;
    rerender({ items: [], offline: false });
    act(dismissed);
    expect(selections).toEqual([]);
    expect(result.current.view.mounted).toBe(false);
  });
});
