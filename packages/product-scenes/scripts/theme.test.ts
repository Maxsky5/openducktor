import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { TOKENS_FILE } from "@openducktor/theme/blocks";
import { sceneThemes, THEME_FILES } from "./theme";

test("the scene theme files match the desktop theme tokens", async () => {
  const expected = sceneThemes(await readFile(TOKENS_FILE, "utf8"));
  for (const scheme of ["light", "dark", "midnight"] as const) {
    const actual = await readFile(THEME_FILES[scheme], "utf8");
    if (actual !== expected[scheme]) {
      throw new Error(
        `The ${scheme} scene theme does not match @openducktor/theme/tokens.css. Run \`bun run build:theme\` in packages/product-scenes.`,
      );
    }
  }
});

test("applies both themes to the replica root only, without desktop selectors", async () => {
  const { light, dark } = sceneThemes(await readFile(TOKENS_FILE, "utf8"));
  expect(light).toContain("@layer product {\n  :where(.stage) :is(.replica, .replica .light) {");
  expect(dark).toContain(':is(:root, .scene)[data-theme="dark"] :where(.stage) .replica {');
  for (const theme of [light, dark]) {
    expect(theme).toContain("--sidebar-foreground:");
    expect(theme).toContain("--success-surface:");
    expect(theme).not.toMatch(/^:root/m);
    expect(theme).not.toContain(".dark");
    expect(theme).not.toContain("@import");
    expect(theme.match(/--brand: #5100ff;/g)).toHaveLength(1);
  }
});
