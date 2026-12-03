import "../../test-support/dom-environment";
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useTranscriptSkeletonExit } from "./use-transcript-skeleton-exit";

type Props = { skeletonLabel: string | null; rowsShow: boolean; reducedMotion?: boolean };

const renderExit = (initialProps: Props) =>
  renderHook(
    ({ skeletonLabel, rowsShow, reducedMotion = false }: Props) =>
      useTranscriptSkeletonExit({
        skeletonLabel,
        rowsShow,
        shownMs: 500,
        exitMs: 170,
        reducedMotion,
      }),
    { initialProps },
  );

describe("useTranscriptSkeletonExit", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("keeps a skeleton that showed behind the rows that come in, then lets it go", () => {
    const { result, rerender } = renderExit({ skeletonLabel: "Loading session", rowsShow: false });
    act(() => jest.advanceTimersByTime(500));

    rerender({ skeletonLabel: null, rowsShow: true });
    expect(result.current).toBe("Loading session");

    act(() => jest.advanceTimersByTime(170));
    expect(result.current).toBeNull();
  });

  test("lets a skeleton that did not show yet go at once", () => {
    const { result, rerender } = renderExit({ skeletonLabel: "Loading session", rowsShow: false });
    act(() => jest.advanceTimersByTime(499));

    rerender({ skeletonLabel: null, rowsShow: true });

    expect(result.current).toBeNull();
  });

  test("swaps at once for a failure and with reduced motion", () => {
    const failure = renderExit({ skeletonLabel: "Loading session", rowsShow: false });
    act(() => jest.advanceTimersByTime(500));
    failure.rerender({ skeletonLabel: null, rowsShow: false });
    expect(failure.result.current).toBeNull();

    const reduced = renderExit({
      skeletonLabel: "Loading session",
      rowsShow: false,
      reducedMotion: true,
    });
    act(() => jest.advanceTimersByTime(500));
    reduced.rerender({ skeletonLabel: null, rowsShow: true, reducedMotion: true });
    expect(reduced.result.current).toBeNull();
  });
});
