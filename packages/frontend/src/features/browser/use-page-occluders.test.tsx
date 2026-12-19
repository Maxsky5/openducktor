import { describe, expect, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import {
  holdPageOccluders,
  pageIsOccluded,
  refreshPageOccluders,
  usePageOccluders,
} from "./use-page-occluders";

describe("usePageOccluders", () => {
  test("follows a host overlay as it opens, moves, and closes", () =>
    withAnimationFrameTestDriver(async (frames) => {
      const { result, unmount } = renderHook(() => usePageOccluders());
      const overlay = document.createElement("div");
      overlay.setAttribute("data-page-occluder", "");
      let left = 10;
      overlay.getBoundingClientRect = () => new DOMRect(left, 20, 100, 100);
      try {
        expect(result.current).toEqual([]);
        await act(async () => document.body.append(overlay));
        expect(result.current[0]?.left).toBe(10);

        left = 40;
        await frames.flushFrame();
        expect(result.current[0]?.left).toBe(40);

        await act(async () => overlay.remove());
        expect(result.current).toEqual([]);
      } finally {
        unmount();
        overlay.remove();
      }
    }));

  test("ignores an overlay that a hidden ancestor hides, and reads it again when it shows", async () => {
    const { result } = renderHook(() => usePageOccluders());
    const surface = document.createElement("div");
    const overlay = document.createElement("div");
    overlay.setAttribute("data-page-occluder", "");
    surface.append(overlay);
    act(() => {
      document.body.append(surface);
    });
    await waitFor(() => expect(result.current).toHaveLength(1));

    act(() => {
      surface.style.visibility = "hidden";
      refreshPageOccluders();
    });
    await waitFor(() => expect(result.current).toEqual([]));

    act(() => {
      surface.style.visibility = "visible";
      refreshPageOccluders();
    });
    await waitFor(() => expect(result.current).toHaveLength(1));

    act(() => {
      surface.remove();
    });
    await waitFor(() => expect(result.current).toEqual([]));
  });

  test("ignores document changes that hold no overlay", async () => {
    const { result } = renderHook(() => usePageOccluders());
    const change = document.createElement("div");
    act(() => {
      document.body.append(change);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result.current).toEqual([]);
    act(() => {
      change.remove();
    });
  });

  test("holds the overlays until each hold ends, and a held overlay still covers its page", async () => {
    const root = document.documentElement;
    const { result, unmount } = renderHook(() => usePageOccluders());
    const overlay = document.createElement("div");
    overlay.setAttribute("data-page-occluder", "");
    overlay.getBoundingClientRect = () => new DOMRect(10, 20, 100, 100);
    try {
      const release = holdPageOccluders();
      const releaseOther = holdPageOccluders();
      await act(async () => document.body.append(overlay));
      expect(root.hasAttribute("data-page-occluders-held")).toBe(true);
      expect(result.current).toHaveLength(1);

      release();
      release();
      expect(root.hasAttribute("data-page-occluders-held")).toBe(true);
      releaseOther();
      expect(root.hasAttribute("data-page-occluders-held")).toBe(false);
    } finally {
      unmount();
      overlay.remove();
    }
  });

  test("tells whether an overlay covers a part of the page box", () => {
    const overlay = { left: 100, top: 100, right: 200, bottom: 200 };

    expect(pageIsOccluded([overlay], { left: 150, top: 150, width: 300, height: 300 })).toBe(true);
    expect(pageIsOccluded([overlay], { left: 0, top: 0, width: 100, height: 100 })).toBe(false);
    expect(pageIsOccluded([], { left: 0, top: 0, width: 100, height: 100 })).toBe(false);
  });

  test("does not observe or schedule frames when disabled, and settles after overlay changes", () =>
    withAnimationFrameTestDriver(async (frames) => {
      const overlay = document.createElement("div");
      overlay.setAttribute("data-page-occluder", "");
      overlay.getBoundingClientRect = () => new DOMRect(10, 20, 100, 100);
      document.body.append(overlay);
      const { result, rerender, unmount } = renderHook(
        ({ enabled }: { enabled: boolean }) => usePageOccluders(enabled),
        { initialProps: { enabled: false } },
      );
      try {
        expect(result.current).toEqual([]);
        expect(frames.pendingFrameCount()).toBe(0);

        rerender({ enabled: true });
        expect(result.current[0]?.left).toBe(10);
        window.dispatchEvent(new Event("pointerdown"));
        for (let step = 0; step < 30; step += 1) {
          await frames.flushFrame();
        }
        expect(frames.pendingFrameCount()).toBe(1);

        window.dispatchEvent(new Event("pointerup"));
        for (let step = 0; step < 30; step += 1) {
          if (frames.pendingFrameCount() === 0) break;
          await frames.flushFrame();
        }
        expect(frames.pendingFrameCount()).toBe(0);
      } finally {
        unmount();
        overlay.remove();
      }
    }));

  test("measures existing overlays on the first enabled render and wakes on ancestor transform moves", () =>
    withAnimationFrameTestDriver(async (frames) => {
      const wrapper = document.createElement("div");
      const overlay = document.createElement("div");
      overlay.setAttribute("data-page-occluder", "");
      let left = 25;
      overlay.getBoundingClientRect = () => new DOMRect(left, 30, 120, 80);
      wrapper.append(overlay);
      document.body.append(wrapper);

      const firstEnabledRenderSnapshots: number[] = [];
      const { result, rerender, unmount } = renderHook(
        ({ enabled }: { enabled: boolean }) => {
          const boxes = usePageOccluders(enabled);
          if (enabled && firstEnabledRenderSnapshots.length === 0) {
            firstEnabledRenderSnapshots.push(boxes.length);
          }
          return boxes;
        },
        { initialProps: { enabled: false } },
      );
      try {
        expect(result.current).toEqual([]);

        // First enabled render sees the open overlay synchronously before child effects run.
        rerender({ enabled: true });
        expect(firstEnabledRenderSnapshots).toEqual([1]);
        expect(result.current[0]?.left).toBe(25);

        // Let the tracker settle.
        for (let step = 0; step < 30; step += 1) {
          if (frames.pendingFrameCount() === 0) break;
          await frames.flushFrame();
        }
        expect(frames.pendingFrameCount()).toBe(0);

        // Repositioning a Radix Popper wrapper via style.transform wakes measurement.
        left = 180;
        await act(async () => {
          wrapper.style.transform = "translate3d(155px, 0px, 0px)";
          await Promise.resolve();
        });
        await frames.flushFrame();
        expect(result.current[0]?.left).toBe(180);
      } finally {
        unmount();
        wrapper.remove();
      }
    }));
});
