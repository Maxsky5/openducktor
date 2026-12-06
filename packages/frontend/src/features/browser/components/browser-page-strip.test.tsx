import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { BrowserPageStrip } from "./browser-page-strip";

/** A 1280 px page in a 500 px area. The thumb is 500 × 500 / 1280 ≈ 195 px of the 500 px track. */
const renderStrip = (pan: number) => {
  const onPan = mock((_pan: number) => {});
  render(
    <BrowserPageStrip
      orientation="horizontal"
      controls="slot"
      pageLength={1280}
      trackLength={500}
      pan={pan}
      onPan={onPan}
    />,
  );
  return { onPan, strip: screen.getByRole("scrollbar", { name: "Pan the page horizontally" }) };
};

describe("BrowserPageStrip", () => {
  test("places its thumb at the pan", () => {
    renderStrip(390);
    const thumb = screen.getByTestId("browser-page-strip-horizontal-thumb");
    // Half of the 780 px pan room puts the thumb at half of its 305 px room.
    expect(Number.parseFloat(thumb.style.left)).toBeCloseTo(152.3, 0);
    expect(Number.parseFloat(thumb.style.width)).toBeCloseTo(195.3, 0);
  });

  test("dragging the thumb pans the page in page px", () => {
    const { onPan } = renderStrip(0);
    const thumb = screen.getByTestId("browser-page-strip-horizontal-thumb");
    thumb.setPointerCapture = () => {};

    fireEvent.pointerDown(thumb, { button: 0, clientX: 10, pointerId: 1 });
    fireEvent.pointerMove(thumb, { clientX: 10 + 304.6875 / 2, pointerId: 1 });
    fireEvent.pointerUp(thumb, { pointerId: 1 });
    fireEvent.pointerMove(thumb, { clientX: 300, pointerId: 1 });

    expect(onPan).toHaveBeenCalledTimes(1);
    expect(onPan.mock.calls[0]?.[0]).toBeCloseTo(390, 5);
  });

  test("a track click pans one visible width toward the click", () => {
    const { onPan, strip } = renderStrip(300);
    strip.getBoundingClientRect = () => new DOMRect(0, 0, 500, 10);

    fireEvent.pointerDown(strip, { button: 0, clientX: 480 });
    fireEvent.pointerDown(strip, { button: 0, clientX: 5 });

    expect(onPan.mock.calls).toEqual([[800], [-200]]);
  });

  test("arrow, Home, and End keys pan the page", () => {
    const { onPan, strip } = renderStrip(100);

    fireEvent.keyDown(strip, { key: "ArrowRight" });
    fireEvent.keyDown(strip, { key: "Home" });
    fireEvent.keyDown(strip, { key: "End" });

    expect(onPan.mock.calls).toEqual([[140], [0], [780]]);
    expect(strip.getAttribute("aria-valuenow")).toBe("100");
    expect(strip.getAttribute("aria-valuemax")).toBe("780");
  });
});
