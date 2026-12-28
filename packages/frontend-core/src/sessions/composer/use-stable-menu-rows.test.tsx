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

  test("a caller can give a new array at each render", () => {
    let renders = 0;
    const { result, rerender } = renderHook(
      ({ ids, menu }: { ids: string[]; menu: string | null }) => {
        renders += 1;
        return useStableMenuRows(rows(...ids), menu);
      },
      { initialProps: { ids: ["a", "c"], menu: "/" } },
    );
    rerender({ ids: ["a", "b", "c"], menu: "/" });
    expect(result.current.map(({ id }) => id)).toEqual(["a", "c", "b"]);
    rerender({ ids: ["b"], menu: "@" });
    rerender({ ids: [], menu: "@" });
    expect(result.current).toEqual([]);
    expect(renders).toBeLessThan(15);
  });

  test("keeps the array of the caller while its order stays", () => {
    const items = rows("a", "b");
    const { result, rerender } = renderHook(() => useStableMenuRows(items, "/"));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
