import { describe, expect, test } from "bun:test";
import type { CodexAppServerFuzzyFileSearchResponse } from "@openducktor/contracts";
import { searchCodexFiles } from "./file-search";
import type { CodexAppServerClient } from "./types";

const createClient = (
  response: CodexAppServerFuzzyFileSearchResponse,
  calls: Array<{ query: string; roots: string[]; cancellationToken: string | null }>,
): CodexAppServerClient =>
  ({
    async fuzzyFileSearch(params) {
      calls.push(params);
      return response;
    },
  }) satisfies CodexAppServerClient;

describe("searchCodexFiles", () => {
  test("calls Codex fuzzyFileSearch and maps ordered file and directory results", async () => {
    const calls: Array<{ query: string; roots: string[]; cancellationToken: string | null }> = [];
    const client = createClient(
      {
        files: [
          {
            root: "/repo/worktree",
            path: "src/main.ts",
            match_type: "file",
            file_name: "main.ts",
            score: 9.75,
            indices: [0, 1, 2],
          },
          {
            root: "/repo/worktree",
            path: "/repo/worktree/src/components/",
            match_type: "directory",
            file_name: "components",
            score: 8,
            indices: null,
          },
          {
            root: "/repo/worktree",
            path: "styles/app.css",
            match_type: "file",
            file_name: "",
            score: 4,
            indices: [],
          },
        ],
      },
      calls,
    );

    await expect(
      searchCodexFiles(client, {
        query: "",
        workingDirectory: "/repo/worktree",
      }),
    ).resolves.toEqual([
      { id: "src/main.ts", path: "src/main.ts", name: "main.ts", kind: "code" },
      {
        id: "src/components",
        path: "src/components",
        name: "components",
        kind: "directory",
      },
      { id: "styles/app.css", path: "styles/app.css", name: "app.css", kind: "css" },
    ]);
    expect(calls).toEqual([{ query: "", roots: ["/repo/worktree"], cancellationToken: null }]);
  });

  test("returns no results when Codex returns an empty files array", async () => {
    const client = createClient({ files: [] }, []);

    await expect(
      searchCodexFiles(client, { query: "src", workingDirectory: "/repo/worktree" }),
    ).resolves.toEqual([]);
  });

  test("does not map escaped absolute paths to project-relative references", async () => {
    const calls: Array<{ query: string; roots: string[]; cancellationToken: string | null }> = [];
    const client = createClient(
      {
        files: [
          {
            root: "/repo/worktree",
            path: "/repo/worktree/../outside.ts",
            match_type: "file",
            file_name: "outside.ts",
            score: 4,
            indices: null,
          },
        ],
      },
      calls,
    );

    await expect(
      searchCodexFiles(client, {
        query: "outside",
        workingDirectory: "/repo/worktree",
      }),
    ).resolves.toEqual([
      {
        id: "/repo/outside.ts",
        path: "/repo/outside.ts",
        name: "outside.ts",
        kind: "code",
      },
    ]);
    expect(calls).toEqual([
      { query: "outside", roots: ["/repo/worktree"], cancellationToken: null },
    ]);
  });

  test("normalizes file paths against the server-reported root", async () => {
    const calls: Array<{ query: string; roots: string[]; cancellationToken: string | null }> = [];
    const client = createClient(
      {
        files: [
          {
            root: "/resolved/repo",
            path: "/resolved/repo/src/main.ts",
            match_type: "file",
            file_name: "main.ts",
            score: 4,
            indices: null,
          },
        ],
      },
      calls,
    );

    await expect(
      searchCodexFiles(client, {
        query: "main",
        workingDirectory: "/repo/worktree",
      }),
    ).resolves.toEqual([{ id: "src/main.ts", path: "src/main.ts", name: "main.ts", kind: "code" }]);
    expect(calls).toEqual([{ query: "main", roots: ["/repo/worktree"], cancellationToken: null }]);
  });

  test("propagates upstream Codex app-server failures", async () => {
    const client: CodexAppServerClient = {
      async fuzzyFileSearch() {
        throw new Error("Codex app-server unavailable");
      },
    };

    await expect(
      searchCodexFiles(client, {
        query: "src",
        workingDirectory: "/repo/worktree",
      }),
    ).rejects.toThrow("Codex app-server unavailable");
  });
});
