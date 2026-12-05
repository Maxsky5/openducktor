import { act, renderHook } from "@testing-library/react";
import { codeHighlighter } from "@/components/ui/markdown-code";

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

/**
 * Loads the lazy modules of the Markdown views, so a test does not wait for its first import.
 * Await it at the top of a test file.
 */
export const loadMarkdownModules = async (): Promise<void> => {
  await Promise.all([import("pele"), loadCodeHighlighter()]);
};
