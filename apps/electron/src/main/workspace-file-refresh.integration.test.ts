import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../../../packages/host/src/adapters/filesystem/filesystem-adapter";
import { createWorkspaceTreeRefresh } from "../../../../packages/host/src/application/filesystem/workspace-tree-refresh";
import {
  refreshWorkspaceFileQueries,
  workspaceFileTreeQueryOptions,
} from "@openducktor/frontend-core/queries/filesystem";
import { scheduleWorkspaceRefresh } from "@openducktor/frontend-core/queries/workspace-refresh";
import type { WorkspaceFileTreeRefreshInput } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";

test("a new branch reads its own host view while the previous sweep's Git callback is pending", async () => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), "odt-query-tree-"));
  const root = await realpath(temporaryRoot);
  let branch = "main";
  const tree = createWorkspaceTreeRefresh(createFilesystemAdapter(), {
    getFileTreeContext: () =>
      Effect.succeed({
        rootPath: root,
        gitDirectory: path.join(root, ".git"),
        branch,
        head: branch,
        targetBranch: null,
        targetRevision: null,
        indexVersion: "index",
        sparsePolicy: "policy",
      }),
    readCheckout: () => Effect.succeed({ root, commonDirectory: path.join(root, ".git") }),
    getStatus: () => Effect.succeed([]),
    listChangedFiles: () => Effect.succeed([]),
    listFiles: () => Effect.succeed([{ path: `${branch}.txt`, kind: "file" }]),
    listFileRegions: () => Effect.succeed([]),
  });
  const readComplete = Promise.withResolvers<void>();
  const gitStarted = Promise.withResolvers<void>();
  const releaseGit = Promise.withResolvers<void>();
  // The test host reads the tree through the real host refresh. Other host commands fail.
  const { queryClient: client } = createTestClientConnection({
    client: {
      filesystemRefreshTree: async (input: WorkspaceFileTreeRefreshInput) => {
        const result = await Effect.runPromise(tree(input));
        if (input.mode === "incremental") readComplete.resolve();
        return result;
      },
    },
  });
  let sweep: Promise<void> | undefined;
  try {
    const main = workspaceFileTreeQueryOptions(TEST_RUNNER_ID, root, null, "main");
    await client.fetchQuery(main);
    sweep = scheduleWorkspaceRefresh(
      client,
      TEST_RUNNER_ID,
      root,
      "incremental",
      async () => {
        await client.fetchQuery(workspaceFileTreeQueryOptions(TEST_RUNNER_ID, root, null, branch));
      },
      {
        consumer: client,
        context: "main",
        priority: 2,
        mayFetch: false,
        run: async () => {
          gitStarted.resolve();
          await releaseGit.promise;
        },
      },
    );
    await Promise.all([readComplete.promise, gitStarted.promise]);
    await client.fetchQuery(main);
    branch = "other";
    const full = refreshWorkspaceFileQueries(client, TEST_RUNNER_ID, root, "full");
    expect(full).toBe(sweep);
    const selected = await client.fetchQuery(
      workspaceFileTreeQueryOptions(TEST_RUNNER_ID, root, null, "other"),
    );
    expect(selected.context?.branch).toBe("other");
    expect(selected.entries.map((entry) => entry.path)).toEqual(["other.txt"]);
  } finally {
    releaseGit.resolve();
    try {
      await sweep;
    } finally {
      client.clear();
      await Effect.runPromise(tree.dispose());
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  }
});
