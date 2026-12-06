import { describe, expect, test } from "bun:test";
import { fileTabLabels } from "./file-tab-labels";

describe("fileTabLabels", () => {
  test("names the root folder of a file at the root of a Windows path", () => {
    const labels = fileTabLabels([
      { id: "one", file: { rootPath: "C:\\work\\one\\", relativePath: "a.ts" } },
      { id: "two", file: { rootPath: "C:\\work\\two", relativePath: "a.ts" } },
    ]);

    expect([...labels.values()]).toEqual([
      { name: "a.ts", folder: "one" },
      { name: "a.ts", folder: "two" },
    ]);
  });
});
