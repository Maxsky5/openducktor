import { useLayoutEffect, useRef } from "react";
import type { EditorStore } from "../model/editor-store";
import type { Box } from "./canvas-geometry";
import { type CanvasSize, readableViewport, showsContent } from "./canvas-viewport";
import type { ViewportMover } from "./use-viewport-mover";

/**
 * A version switch keeps the canvas and its viewport, and gives the editor the store of the new
 * session. When the new workflow does not fully show there, such as a small version after a pan
 * down a large one, the canvas fits it before the paint.
 */
export const useRefitOnSession = (
  store: EditorStore,
  content: Box | null,
  mover: ViewportMover,
  canvasSize: () => CanvasSize,
): void => {
  const shown = useRef(store);
  useLayoutEffect(() => {
    if (shown.current === store) return;
    shown.current = store;
    if (content === null) return;
    const size = canvasSize();
    if (!showsContent(content, mover.target(), size))
      mover.move(readableViewport(content, size), false);
  }, [store, content, mover, canvasSize]);
};
