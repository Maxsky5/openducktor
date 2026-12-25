import "../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { useStableMenuRows } from "./use-stable-menu-rows";

const rows = (...ids: string[]) => ids.map((id) => ({ id }));

type Menu = { items: { id: string }[]; menu: string | null };

describe("useStableMenuRows", () => {
  test("late rows of an open menu go after the shown rows", () => {
    const openMenu: Menu = { items: rows("a", "c"), menu: "/" };
    const { result, rerender } = renderHook(
      ({ items, menu }: Menu) => useStableMenuRows(items, menu),
      { initialProps: openMenu },
    );
    const ids = () => result.current.map(({ id }) => id);
    rerender({ items: rows("a", "b", "c"), menu: "/" });
    expect(ids()).toEqual(["a", "c", "b"]);
    rerender({ items: rows("a", "b"), menu: "/" });
    expect(ids()).toEqual(["a", "b"]);
    // Another query, or a menu that opens again, uses the normal order.
    rerender({ items: rows("a", "b", "c"), menu: "/x" });
    expect(ids()).toEqual(["a", "b", "c"]);
    rerender({ items: rows("a", "b", "bb", "c"), menu: null });
    expect(ids()).toEqual(["a", "b", "bb", "c"]);
  });
});
