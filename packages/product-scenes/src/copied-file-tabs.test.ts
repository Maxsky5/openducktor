import { describe, expect, test } from "bun:test";
import { MAC_KEYS, PC_KEYS, keyPlatform } from "./replicas/keys";
import { FILE_MANAGERS, fileMenuGroups } from "./replicas/studio/FileMenu";
import { codeTokens, type CodeTone } from "./replicas/studio/FileView";
import { OPEN_IN_DEFAULT } from "./sample/worktree";
import { DIALOG_LINES } from "./scenes/file-tabs/sample";
import {
  importProduct,
  importProductDependency,
  readProductWords,
} from "./test-support/product-source";

const FEATURES = "packages/frontend/src/features";

// SAFETY: open-in-tool-metadata-model.ts exports this function, and a missing export fails the test.
const { getOpenInToolLabel } = await importProduct<{
  getOpenInToolLabel: (tool: "finder" | "explorer" | "vscode") => string;
}>(
  "packages/frontend/src/components/features/agents/agent-studio-git-panel/open-in-tool-metadata-model.ts",
);
// SAFETY: pierre-config.ts exports the themes of the editor, and a missing export fails the test.
const { PIERRE_DIFF_THEME } = await importProduct<{
  PIERRE_DIFF_THEME: { dark: string; light: string };
}>("packages/frontend/src/lib/diff/pierre-config.ts");

type EditorToken = { content: string; color?: string };
type Highlighter = {
  codeToTokens: (
    code: string,
    options: { lang: string; theme: string; tokenizeTimeLimit: number },
  ) => { tokens: EditorToken[][] };
};
// SAFETY: @pierre/diffs exports its highlighter, and a missing export fails the test.
const { getSharedHighlighter } = await importProductDependency<{
  getSharedHighlighter: (options: { themes: string[]; langs: string[] }) => Promise<Highlighter>;
}>("@pierre/diffs", "packages/frontend/package.json");

const SAMPLE = DIALOG_LINES.map((line) => codeTokens(line));
// The highlighter loads its themes and its grammar once, before the test cases. Without a time
// limit, a slow machine colors every token.
const highlighter = await getSharedHighlighter({
  themes: [PIERRE_DIFF_THEME.dark, PIERRE_DIFF_THEME.light],
  langs: ["tsx"],
});
const highlight = (theme: "light" | "dark"): readonly (readonly EditorToken[])[] =>
  highlighter.codeToTokens(
    SAMPLE.map((tokens) => tokens.map(({ text }) => text).join("")).join("\n"),
    { lang: "tsx", theme: PIERRE_DIFF_THEME[theme], tokenizeTimeLimit: 0 },
  ).tokens;
const EDITOR_TOKENS = { light: highlight("light"), dark: highlight("dark") };

const menuWords = await readProductWords([`${FEATURES}/file-actions/file-menu-items.tsx`]);
const menuModel = await readProductWords([`${FEATURES}/file-actions/use-file-menu.ts`]);
const styles = await Bun.file(
  new URL("replicas/studio/FileView.css", import.meta.url).pathname,
).text();

/** The colors that FileView.css gives to each tone, in the light theme and in the dark theme. */
function toneColor(tone: CodeTone, theme: "light" | "dark"): string {
  const values = [...styles.matchAll(new RegExp(`--code-${tone}: (#[0-9a-f]+);`, "g"))].map(
    (match) => match[1] ?? "",
  );
  const value = theme === "light" ? values[0] : (values[1] ?? values[0]);
  if (!value) throw new Error(`FileView.css has no color for ${tone}.`);
  return value;
}

describe("the copied file tabs", () => {
  test("the menu of a file lists the items of the app in their order", () => {
    const labels = fileMenuGroups(OPEN_IN_DEFAULT.label, keyPlatform(MAC_KEYS))
      .flat()
      .map(({ label }) => label);
    expect(labels[0]).toBe(`Open in ${getOpenInToolLabel("vscode")}`);
    const source = [
      "Open in {getOpenInToolLabel(primaryTool.toolId)}",
      "Open with </SubTrigger>",
      "Open with default app",
      "{menu.revealLabel}",
      'label="Download"',
      "Copy file name",
      "Copy relative path",
      "Copy full path",
    ].map((text) => menuWords.indexOf(text));
    expect(source.every((place) => place >= 0)).toBe(true);
    expect(source).toEqual(source.toSorted((left, right) => left - right));
    expect(labels.slice(1)).toEqual([
      "Open with",
      "Open with default app",
      `Reveal in ${getOpenInToolLabel("finder")}`,
      "Download",
      "Copy file name",
      "Copy relative path",
      "Copy full path",
    ]);
  });

  test("Reveal names the file manager of each platform", () => {
    expect(menuModel).toContain("revealLabel: `Reveal in ${fileManager}`");
    expect<string>(FILE_MANAGERS[keyPlatform(MAC_KEYS)]).toBe(getOpenInToolLabel("finder"));
    expect<string>(FILE_MANAGERS[keyPlatform(PC_KEYS)]).toBe(getOpenInToolLabel("explorer"));
  });

  test.each(["light", "dark"] as const)(
    "the code has the token colors of the %s theme of the editor",
    (theme) => {
      // Each letter with its color. A space has no color on the screen.
      const letters = (text: string, color = ""): string[] =>
        [...text].map((letter) => (letter === " " ? "" : `${letter} ${color.toLowerCase()}`));
      expect(
        SAMPLE.map((tokens) =>
          tokens.flatMap(({ text, tone }) => letters(text, toneColor(tone, theme))),
        ),
      ).toEqual(
        EDITOR_TOKENS[theme].map((tokens) =>
          tokens.flatMap(({ content, color }) => letters(content, color)),
        ),
      );
    },
  );
});
