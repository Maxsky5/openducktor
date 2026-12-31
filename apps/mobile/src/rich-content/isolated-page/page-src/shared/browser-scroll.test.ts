import { expect, test } from "bun:test";
import { createBrowserScroll } from "./browser-scroll";

test("a swipe coasts in page coordinates and the next touch stops it without a click", () => {
  const request = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  const frames = new Map<number, (time: number) => void>();
  let id = 0;
  globalThis.requestAnimationFrame = (draw) => {
    frames.set(++id, draw);
    return id;
  };
  globalThis.cancelAnimationFrame = (key) => {
    if (key != null) frames.delete(key);
  };
  try {
    const point = { x: 25, y: 80 };
    const deltas: number[] = [];
    const scroll = createBrowserScroll(({ deltaY }) => deltas.push(deltaY));
    const tick = (time: number) => {
      const current = frames.get(id);
      frames.delete(id);
      current?.(time);
    };
    expect(scroll.begin(0)).toBe(false);
    scroll.move(point, 0, 40, 2, 40);
    scroll.release(point, 2, 45);
    tick(61);
    tick(77);
    expect(deltas[0]).toBe(80);
    expect(deltas[1]).toBeGreaterThan(deltas[2]!);
    expect(deltas[2]).toBeGreaterThan(0);
    expect(scroll.begin(80)).toBe(true);
    tick(93);
    expect(deltas).toHaveLength(3);
    scroll.move(point, 0, 40, 2, 120);
    scroll.release(point, 2, 330);
    expect(frames.size).toBe(0);
  } finally {
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
  }
});
