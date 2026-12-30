import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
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
      expect(result.current.view.modalMounted).toBe(false);

      act(() => result.current.begin().open("new choices"));
      act(() => previous.close(() => selections.push("stale choice")));
      expect(result.current.view.closing).toBe(false);
      expect(selections).toEqual([]);

      act(() => result.current.view.close(() => selections.push("chat13")));
      if (nativeModal) {
        expect(selections).toEqual([]);
        act(() => result.current.view.hide());
        expect(result.current.view.modalMounted).toBe(true);
        act(() => result.current.view.dismissed());
      }
      expect(selections).toEqual(["chat13"]);
    });
  }

  test("a late measurement cannot reopen the menu after a cell is reused", () => {
    const { result, rerender } = renderMenu(true);
    const pending = result.current.begin();
    rerender("chat13");
    rerender("chat0");
    act(() => pending.open("old choices"));
    expect(result.current.view.placement).toBeNull();
  });
});
