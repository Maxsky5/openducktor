import { describe, expect, test } from "bun:test";
import type { CodexAppServerFuzzyFileSearchResponse } from "@openducktor/contracts";
import {
  createAdapterWithTransport,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import type { CodexJsonRpcRequest, CodexJsonRpcTransport } from "./types";

type MalformedFuzzyFileSearchResponse = {
  files: Array<{
    root: string;
    path: string;
    match_type: string;
    file_name: string;
    score: number;
    indices: number[] | null;
  }>;
};

const createTransport = (
  response: CodexAppServerFuzzyFileSearchResponse | MalformedFuzzyFileSearchResponse,
) => {
  const calls: CodexJsonRpcRequest[] = [];
  const transport: CodexJsonRpcTransport = {
    async request(request) {
      calls.push(request);
      if (request.method === "fuzzyFileSearch") {
        return response;
      }
      throw new Error(`Unexpected method '${request.method}'.`);
    },
  };
  return { calls, transport };
};

describe("CodexAppServerAdapter file search", () => {
  test("maps fuzzy file search results from the bound Codex runtime", async () => {
    const { calls, transport } = createTransport({
      files: [
        {
          root: "/repo/worktree",
          path: "src/main.ts",
          match_type: "file",
          file_name: "main.ts",
          score: 10,
          indices: [0, 1],
        },
        {
          root: "/repo/worktree",
          path: "src/components",
          match_type: "directory",
          file_name: "components",
          score: 9,
          indices: null,
        },
      ],
    });
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.searchFiles({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktree",
        query: "src",
      }),
    ).resolves.toEqual([
      { id: "src/main.ts", path: "src/main.ts", name: "main.ts", kind: "code" },
      { id: "src/components", path: "src/components", name: "components", kind: "directory" },
    ]);

    expect(calls).toEqual([
      {
        method: "fuzzyFileSearch",
        params: { query: "src", roots: ["/repo/worktree"], cancellationToken: null },
      },
    ]);
  });

  test("rejects malformed fuzzy file search payloads", async () => {
    const { transport } = createTransport({
      files: [
        {
          root: "/repo/worktree",
          path: "src/link",
          match_type: "symlink",
          file_name: "link",
          score: 1,
          indices: null,
        },
      ],
    });
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.searchFiles({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktree",
        query: "link",
      }),
    ).rejects.toThrow("Invalid option");
  });

  test("rejects non-Codex runtime inputs", async () => {
    const { transport } = createTransport({ files: [] });
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.searchFiles({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
        query: "src",
      }),
    ).rejects.toThrow("Codex App Server can only search files for runtime 'codex'.");
  });
});
