import { describe, expect, test } from "bun:test";
import type { WorkspaceFileTreeEntry } from "@openducktor/contracts";
import { buildFilePathIndex, searchFilePaths } from "./file-path-search";

const entry = (path: string, kind: "file" | "directory" = "file"): WorkspaceFileTreeEntry => ({
  kind,
  path,
  size: 1,
  mtimeMs: 1,
  gitStatus: null,
});

const search = (paths: string[], query: string, limit?: number) =>
  searchFilePaths(buildFilePathIndex(paths.map((path) => entry(path))), query, limit).map(
    (match) => match.path,
  );

describe("searchFilePaths", () => {
  test("matches characters in order with gaps, and ignores case", () => {
    expect(search(["src/SessionPanel.tsx", "src/other.ts"], "sspl")).toEqual([
      "src/SessionPanel.tsx",
    ]);
  });

  test("ranks a match in the file name above a match only in the folder path", () => {
    expect(search(["panel/a/b/other.ts", "deep/folder/x/panel.ts"], "panel")).toEqual([
      "deep/folder/x/panel.ts",
      "panel/a/b/other.ts",
    ]);
  });

  test("ranks a match on word starts and runs of letters above a scattered match", () => {
    const index = buildFilePathIndex(
      ["ui/resizable-panel.tsx", "src/features/session-panel.tsx"].map((path) => entry(path)),
    );
    expect(searchFilePaths(index, "spanel")).toEqual([
      {
        path: "src/features/session-panel.tsx",
        nameStart: 13,
        positions: [13, 21, 22, 23, 24, 25],
      },
      { path: "ui/resizable-panel.tsx", nameStart: 3, positions: [5, 13, 14, 15, 16, 17] },
    ]);
  });

  test("ranks the shorter path first on a tie", () => {
    expect(search(["a/long/path/index.ts", "src/index.ts", "index.ts"], "index")).toEqual([
      "index.ts",
      "src/index.ts",
      "a/long/path/index.ts",
    ]);
  });

  test("ranks the shorter file name first on a tie, before the shorter path", () => {
    expect(
      search(
        ["test-utils/session-panel-fixtures.ts", "src/features/session-panels/session-panel.tsx"],
        "spanel",
      ),
    ).toEqual([
      "src/features/session-panels/session-panel.tsx",
      "test-utils/session-panel-fixtures.ts",
    ]);
  });

  test("keeps a match whose word starts skip a letter that the query needs", () => {
    expect(search(["src/a1b2c_b.ts"], "abc")).toEqual(["src/a1b2c_b.ts"]);
  });

  test("lists files only", () => {
    const index = buildFilePathIndex([entry("src", "directory"), entry("src/source.ts")]);
    expect(searchFilePaths(index, "src").map((match) => match.path)).toEqual(["src/source.ts"]);
  });

  test("gives the positions of the matched characters", () => {
    const index = buildFilePathIndex([entry("src/app.tsx"), entry("app/main.ts")]);
    expect(searchFilePaths(index, "app")).toEqual([
      { path: "src/app.tsx", nameStart: 4, positions: [4, 5, 6] },
      { path: "app/main.ts", nameStart: 4, positions: [0, 1, 2] },
    ]);
  });

  test("keeps the best matches up to the limit", () => {
    const paths = Array.from({ length: 80 }, (_unused, index) => `dir/${"x".repeat(index)}a.ts`);
    const results = search(paths, "a", 50);
    expect(results).toHaveLength(50);
    expect(results[0]).toBe("dir/a.ts");
  });

  test("an empty query has no results", () => {
    expect(search(["a.ts"], "  ")).toEqual([]);
  });

  test("searches 50,000 files within 100 ms", () => {
    const index = buildFilePathIndex(
      Array.from({ length: 50_000 }, (_unused, position) =>
        entry(`packages/module-${position % 97}/src/feature-${position}/component-${position}.tsx`),
      ),
    );
    const startedAt = performance.now();
    for (const query of ["c", "co", "com", "comp", "compo"]) searchFilePaths(index, query);
    expect((performance.now() - startedAt) / 5).toBeLessThan(100);
  });
});
