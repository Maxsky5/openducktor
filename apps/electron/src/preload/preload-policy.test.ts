import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

test("the preload reads the clipboard only through the main process", () => {
  const source = readFileSync(resolve(import.meta.dir, "preload.ts"), "utf8");

  expect(source).not.toMatch(/\bclipboard\.read|[{,]\s*clipboard\b/);
});
