import { expect, test } from "bun:test";
import path from "node:path";
import { isContainedPath } from "./workspace-files-paths";

test.each([
  ["/repo", true],
  ["/repo/src/main.ts", true],
  ["/repo/..notes", true],
  ["/repo/../x", false],
  ["/repo-other", false],
])("%s is in /repo: %s", (candidate, contained) => {
  expect(isContainedPath({ relative: path.posix.relative }, "/repo", candidate)).toBe(contained);
});
