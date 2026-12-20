import { expect } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { codeHighlighter } from "@/components/ui/markdown-code";
import { useDiagramRenderer } from "@/components/ui/markdown-diagram";

/** Loads the code highlighter in `act`, so its late state change does not update a test's views. */
const loadCodeHighlighter = async (): Promise<void> => {
  if (codeHighlighter.getState().status === "loading") {
    const settled = new Promise<void>((resolve) => {
      const stop = codeHighlighter.subscribe(() => {
        stop();
        resolve();
      });
    });
    const hook = renderHook(() => codeHighlighter.useModule(true));
    await act(() => settled);
    hook.unmount();
  }
  const state = codeHighlighter.getState();
  if (state.status === "failed") {
    throw new Error(`Code highlighter failed to load: ${state.message}`);
  }
};

/** Loads the diagram renderer in `act`, so its late state change does not update a test's views. */
const loadDiagramRenderer = async (): Promise<void> => {
  const hook = renderHook(() => useDiagramRenderer(true));
  await waitFor(() => expect(hook.result.current.status).not.toBe("loading"));
  const state = hook.result.current;
  hook.unmount();
  if (state.status === "failed") {
    throw new Error(`Diagram renderer failed to load: ${state.message}`);
  }
};

/**
 * Loads the lazy modules of the Markdown views, so a test does not wait for its first import.
 * Await it at the top of a test file.
 */
export const loadMarkdownModules = async (): Promise<void> => {
  // Run sequentially: waitFor clears IS_REACT_ACT_ENVIRONMENT while act snapshots and restores it,
  // so running both concurrently can leave IS_REACT_ACT_ENVIRONMENT set to false for later tests.
  await loadDiagramRenderer();
  await loadCodeHighlighter();
};
