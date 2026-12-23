import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { SessionsScreenState } from "./session-list-model";
import { useSkeletonCover } from "./use-skeleton-cover";

const render = (state: SessionsScreenState) =>
  renderHook(({ state: current }) => useSkeletonCover(current), { initialProps: { state } });

describe("useSkeletonCover", () => {
  test("keeps the skeleton over a list that replaces it until the list shows its rows", () => {
    const { result, rerender } = render("loading");
    expect(result.current.skeletonShows).toBe(true);

    rerender({ state: "list" });
    expect(result.current.skeletonShows).toBe(true);

    act(() => result.current.markListDrawn());
    expect(result.current.skeletonShows).toBe(false);
  });

  test("covers the list again after a new load", () => {
    const { result, rerender } = render("loading");
    rerender({ state: "list" });
    act(() => result.current.markListDrawn());

    rerender({ state: "loading" });
    rerender({ state: "list" });
    expect(result.current.skeletonShows).toBe(true);
  });

  test("shows no skeleton over a list that replaces another view", () => {
    const { result, rerender } = render("no_sessions");
    expect(result.current.skeletonShows).toBe(false);

    rerender({ state: "list" });
    expect(result.current.skeletonShows).toBe(false);
  });
});
