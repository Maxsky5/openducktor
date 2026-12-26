import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useKeptListHeight } from "./use-kept-list-height";

test("the open list keeps its height when late rows arrive, until the query changes", () => {
  const { result, rerender } = renderHook(useKeptListHeight, {
    initialProps: { menu: "/", rowCount: 1, loadsLateRows: true },
  });
  act(() => result.current.onListHeight(48));
  expect(result.current.keptHeight).toBeNull();
  rerender({ menu: "/", rowCount: 3, loadsLateRows: false });
  expect(result.current.keptHeight).toBe(48);
  rerender({ menu: "/", rowCount: 4, loadsLateRows: false });
  expect(result.current.keptHeight).toBe(48);
  rerender({ menu: "/d", rowCount: 5, loadsLateRows: false });
  expect(result.current.keptHeight).toBeNull();
});

test("the first rows of an empty list use the normal height", () => {
  const { result, rerender } = renderHook(useKeptListHeight, {
    initialProps: { menu: "/", rowCount: 0, loadsLateRows: true },
  });
  act(() => result.current.onListHeight(76));
  rerender({ menu: "/", rowCount: 3, loadsLateRows: false });
  expect(result.current.keptHeight).toBeNull();
});

test("late rows that come before the first layout use the normal height", () => {
  const { result, rerender } = renderHook(useKeptListHeight, {
    initialProps: { menu: "/", rowCount: 1, loadsLateRows: true },
  });
  rerender({ menu: "/", rowCount: 3, loadsLateRows: false });
  expect(result.current.keptHeight).toBeNull();
});
