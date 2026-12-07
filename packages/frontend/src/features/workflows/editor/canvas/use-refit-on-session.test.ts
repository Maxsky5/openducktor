import { describe, expect, test } from "bun:test";
import { newWorkflowDocument } from "@openducktor/workflows";
import type { Viewport } from "@xyflow/react";
import { renderHook } from "@testing-library/react";
import { createEditorStore, type EditorStore } from "../model/editor-store";
import type { Box } from "./canvas-geometry";
import { readableViewport } from "./canvas-viewport";
import { useRefitOnSession } from "./use-refit-on-session";
import type { ViewportMover } from "./use-viewport-mover";

const SIZE = { width: 800, height: 600 };
const canvasSize = () => SIZE;

/** The store of one editor session, as each version switch makes one. */
const sessionStore = (): EditorStore =>
  createEditorStore(
    {
      workflowId: "flow",
      document: newWorkflowDocument("flow", "Flow"),
      readOnly: true,
      hasDraft: false,
      viewPositions: {},
    },
    { saveDraft: async (workflowId) => ({ workflowId }) },
  );

/** A mover at `viewport` that records each move. */
const moverAt = (viewport: Viewport) => {
  const moves: { next: Viewport; animate: boolean }[] = [];
  const mover: ViewportMover = {
    target: () => viewport,
    move: (next, animate) => void moves.push({ next, animate }),
  };
  return { mover, moves };
};

const small: Box = { x: 0, y: 0, width: 300, height: 200 };
const tall: Box = { ...small, height: 400 };

describe("useRefitOnSession", () => {
  test("fits a new session at once when its content does not show", () => {
    // A pan far down a large version.
    const { mover, moves } = moverAt({ x: 0, y: -2000, zoom: 0.85 });
    const view = renderHook(({ store }) => useRefitOnSession(store, small, mover, canvasSize), {
      initialProps: { store: sessionStore() },
    });
    expect(moves).toEqual([]);

    view.rerender({ store: sessionStore() });

    expect(moves).toEqual([{ next: readableViewport(small, SIZE), animate: false }]);
  });

  test("keeps the viewport of a new session whose content shows", () => {
    const { mover, moves } = moverAt(readableViewport(small, SIZE));
    const view = renderHook(({ store }) => useRefitOnSession(store, small, mover, canvasSize), {
      initialProps: { store: sessionStore() },
    });

    view.rerender({ store: sessionStore() });

    expect(moves).toEqual([]);
  });

  test("keeps the viewport when the content of the same session changes", () => {
    const { mover, moves } = moverAt({ x: 0, y: -2000, zoom: 0.85 });
    const store = sessionStore();
    const view = renderHook(({ content }) => useRefitOnSession(store, content, mover, canvasSize), {
      initialProps: { content: small },
    });

    view.rerender({ content: tall });

    expect(moves).toEqual([]);
  });
});
