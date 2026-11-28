/**
 * Highlights fenced code with `@pierre/highlights`, the highlighter of the diff views, in the same
 * Pierre themes. The Markdown views use it through Words, and the visual editor uses its tokens.
 * The highlighter loads the first time that a view or the editor shows a code fence.
 */
import type { ThemedToken } from "@pierre/highlights";
import type { CodeHighlighterPlugin } from "@pierre/words/html";
import { createLazyModule, type LazyModuleState } from "./markdown-lazy-module";

export type CodeHighlighter = {
  /** The highlighter of the Markdown views. */
  plugin: CodeHighlighterPlugin;
  /** The tokens of each line, or `null` for a language that the highlighter does not know. */
  tokenize(code: string, language: string): ThemedToken[][] | null;
};

const highlighter = createLazyModule(async (): Promise<CodeHighlighter> => {
  const [
    { codeToTokens, isSupportedLanguage },
    { createHighlightsPlugin },
    { default: light },
    { default: dark },
  ] = await Promise.all([
    import("@pierre/highlights"),
    import("@pierre/words/highlights"),
    import("@pierre/highlights/themes/pierre-light"),
    import("@pierre/highlights/themes/pierre-dark"),
  ]);
  // `light-dark()` follows the `color-scheme` of the theme, so a theme change needs no new render.
  const options = { themes: { light, dark }, defaultColor: "light-dark()" };
  return {
    plugin: createHighlightsPlugin(options),
    tokenize: (code, language) =>
      isSupportedLanguage(language)
        ? codeToTokens(code, { ...options, lang: language }).tokens
        : null,
  };
});

/** The code highlighter. It starts to load when `needed` is true. */
export const useCodeHighlighter = (needed: boolean): LazyModuleState<CodeHighlighter> =>
  highlighter.useModule(needed);

/** The code highlighter, for code outside React. It does not start the load. */
export const readCodeHighlighter = highlighter.getState;

/** Calls `listener` when the code highlighter loads or fails. Returns the unsubscribe function. */
export const subscribeCodeHighlighter = highlighter.subscribe;

/** The note below a code block when the highlighter did not load. */
export const CODE_HIGHLIGHT_FAILURE_CLASS_NAME =
  "m-0 border-t border-border px-3.5 py-2 text-[11px] text-muted-foreground";

export const codeHighlightFailureText = (message: string): string =>
  `Syntax highlighting unavailable: ${message}`;

/** True when the text can hold a fenced code block. */
export const mayHaveCodeFence = (markdown: string): boolean =>
  markdown.includes("```") || markdown.includes("~~~");
