import { createCachedLoader } from "@/lib/lazy-view";

export const markdownLoader = createCachedLoader(
  "Visual editor Markdown check",
  () => import("./task-description-markdown"),
);
export const visualEditorLoader = createCachedLoader(
  "Visual editor",
  () => import("./task-description-visual-editor"),
);

/** Loads the code of Visual mode before a form shows its description. */
export const preloadVisualEditor = (): void => {
  markdownLoader.preload();
  visualEditorLoader.preload();
};
