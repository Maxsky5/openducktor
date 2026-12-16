import { describe, expect, test } from "bun:test";
import {
  clampGalleryIndex,
  clampPanOffset,
  clampZoomScale,
  filmstripScrollOffset,
  galleryCounterLabel,
  nextDoubleTapScale,
  shouldDismissOnVerticalDrag,
} from "./gallery-model";

describe("gallery-model", () => {
  test("clamps gallery index and formats counter label only for multi-item galleries", () => {
    expect(clampGalleryIndex(-3, 4)).toBe(0);
    expect(clampGalleryIndex(9, 4)).toBe(3);
    expect(clampGalleryIndex(2, 0)).toBe(0);
    expect(galleryCounterLabel(0, 1)).toBeNull();
    expect(galleryCounterLabel(1, 5)).toBe("2 / 5");
  });

  test("clamps zoom scale, double-tap toggle, and pan offsets within viewport bounds", () => {
    expect(clampZoomScale(0.4)).toBe(1);
    expect(clampZoomScale(8)).toBe(4);
    expect(nextDoubleTapScale(1)).toBe(2.5);
    expect(nextDoubleTapScale(2)).toBe(1);

    expect(clampPanOffset(50, 1, 400)).toBe(0);
    expect(clampPanOffset(260, 2, 400)).toBe(200);
    expect(clampPanOffset(-260, 2, 400)).toBe(-200);
  });

  test("decides vertical swipe dismiss by distance or downward flick velocity", () => {
    expect(shouldDismissOnVerticalDrag(130, 100)).toBe(true);
    expect(shouldDismissOnVerticalDrag(40, 1200)).toBe(true);
    expect(shouldDismissOnVerticalDrag(10, 1200)).toBe(false);
    expect(shouldDismissOnVerticalDrag(-120, -1000)).toBe(false);
    expect(shouldDismissOnVerticalDrag(60, 200)).toBe(false);
  });

  test("computes centered filmstrip scroll offset clamped to content bounds", () => {
    const base = { thumbWidth: 56, gap: 8, paddingHorizontal: 12, viewportWidth: 320 };
    expect(filmstripScrollOffset({ ...base, activeIndex: 1, itemCount: 3 })).toBe(0);
    expect(filmstripScrollOffset({ ...base, activeIndex: 0, itemCount: 1 })).toBe(0);
    expect(
      filmstripScrollOffset({ ...base, activeIndex: 5, itemCount: 10, viewportWidth: 0 }),
    ).toBe(0);

    // 10 items: contentWidth = 24 + 560 + 72 = 656, maxScroll = 336.
    expect(filmstripScrollOffset({ ...base, activeIndex: 0, itemCount: 10 })).toBe(0);
    expect(filmstripScrollOffset({ ...base, activeIndex: 5, itemCount: 10 })).toBe(200);
    expect(filmstripScrollOffset({ ...base, activeIndex: 9, itemCount: 10 })).toBe(336);
  });
});
