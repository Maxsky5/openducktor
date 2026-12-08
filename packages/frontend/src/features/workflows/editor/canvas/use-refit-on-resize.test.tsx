import { describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import type { Viewport } from "@xyflow/react";
import { type ReactElement, useRef } from "react";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import type { Box } from "./canvas-geometry";
import { readableViewport } from "./canvas-viewport";
import { LABEL_MIN_ZOOM } from "./edge-labels";
import { useRefitOnResize } from "./use-refit-on-resize";
import type { ViewportMover } from "./use-viewport-mover";

const originalResizeObserver = globalThis.ResizeObserver;
const sizeKeys = ["clientWidth", "clientHeight"] as const;
const originalSize = sizeKeys.map((key) =>
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
);

/** The size of every element, which the test sets, and a resize notice that the test sends. */
const installCanvasSize = (size: { width: number; height: number }): (() => void) => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => size.width,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => size.height,
  });
  let notify = () => {};
  globalThis.ResizeObserver = class implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      notify = () => callback([], this);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  return () => notify();
};

const content: Box = { x: 0, y: 0, width: 700, height: 700 };

function Canvas({ mover }: { mover: ViewportMover }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useRefitOnResize(ref, content, mover);
  return <div ref={ref} />;
}

describe("useRefitOnResize", () => {
  test("keeps the whole workflow in view when a panel narrows the canvas", () => {
    const endBody = restoreAfterTestBody(() => {
      cleanup();
      globalThis.ResizeObserver = originalResizeObserver;
      sizeKeys.forEach((key, index) => {
        const descriptor = originalSize[index];
        if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
        else Reflect.deleteProperty(HTMLElement.prototype, key);
      });
    });
    try {
      const size = { width: 1000, height: 900 };
      const notifyResize = installCanvasSize(size);
      let shown: Viewport = readableViewport(content, size);
      const mover: ViewportMover = {
        target: () => shown,
        move: (next) => {
          shown = next;
        },
      };
      render(<Canvas mover={mover} />);

      size.width = 560;
      notifyResize();

      expect(shown.zoom).toBeGreaterThanOrEqual(LABEL_MIN_ZOOM);
      expect(shown.x).toBeGreaterThanOrEqual(0);
      expect(content.width * shown.zoom + shown.x).toBeLessThanOrEqual(size.width);
    } finally {
      endBody();
    }
  });
});
