import { describe, expect, test } from "bun:test";
import { EXTERNAL_FILE_STREAMS_CAPABILITY, MEDIA_PREVIEW_CAPABILITY } from "@openducktor/contracts";
import type {
  WorkspaceFileTreeRefreshResult,
  WorkspaceTextFileReadResult,
  WorkspaceTextFileWriteInput,
  WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import {
  filesystemQueryKeys,
  refreshWorkspaceFileQueries,
  workspaceFilePreviewQueryOptions,
  workspaceFileTreeQueryOptions,
  workspaceImageFileQueryOptions,
  workspaceTextFileQueryOptions,
  workspaceTextFileWriteMutationOptions,
} from "./filesystem";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

const saveTextFile = (queryClient: QueryClient, input: WorkspaceTextFileWriteInput) =>
  queryClient
    .getMutationCache()
    .build(queryClient, workspaceTextFileWriteMutationOptions(queryClient))
    .execute(input);

const textResult = (rootPath: string, relativePath: string): WorkspaceTextFileWriteResult => ({
  kind: "text",
  rootPath,
  relativePath,
  contents: "text",
  size: 4,
  mtimeMs: 1,
  revision: "revision-1",
});

test.each([".png", "nested/.PNG", "nested.png/jpg", "picture.avif"])(
  "the preview reads saved text for %s",
  async (relativePath) => {
    const rootPath = "/tmp";
    const scope = { kind: "local" } as const;
    const initial = textResult(rootPath, relativePath);
    const { queryClient } = createTestClientConnection({
      client: {
        filesystemReadTextFile: async () => initial,
        filesystemWriteTextFile: async ({ contents }) => ({
          ...initial,
          contents,
          size: contents.length,
          mtimeMs: 2,
          revision: "revision-2",
        }),
      },
    });
    try {
      const preview = workspaceFilePreviewQueryOptions(
        TEST_RUNNER_ID,
        rootPath,
        relativePath,
        scope,
      );
      await queryClient.fetchQuery(preview);
      const saved = await saveTextFile(queryClient, {
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath,
        scope,
        contents: "saved",
        revision: initial.revision,
      });

      expect(queryClient.getQueryData(preview.queryKey)).toEqual(saved);
    } finally {
      queryClient.clear();
    }
  },
);

test.each([null, MEDIA_PREVIEW_CAPABILITY, EXTERNAL_FILE_STREAMS_CAPABILITY])(
  "external media reads respect host support (missing %s) and retain the file scope",
  async (missing) => {
    const inputs: Parameters<HostClient["filesystemReadTextFile"]>[0][] = [];
    const host = createTestHostConnection({
      hasCapability: (name) => name !== missing,
      client: {
        filesystemReadTextFile: async (input) => {
          inputs.push(input);
          return {
            ...input,
            kind: "media",
            mime: "audio/wav",
            streamId: crypto.randomUUID(),
            revision: "rev",
            size: 3,
            mtimeMs: 0,
          };
        },
      },
    });
    const { queryClient } = createTestClientConnection({ host });
    const scope = { kind: "local" } as const;
    const preview = workspaceFilePreviewQueryOptions(TEST_RUNNER_ID, "/tmp", "sample.WAV", scope, {
      mediaPreview: true,
    });
    try {
      expect(preview.gcTime).toBe(0);
      const ordinary = workspaceFilePreviewQueryOptions(
        TEST_RUNNER_ID,
        "/tmp",
        "sample.WAV",
        scope,
      );
      expect(ordinary.queryKey).not.toEqual(preview.queryKey);
      if (!missing) {
        await queryClient.fetchQuery(preview);
        expect(inputs).toEqual([
          {
            runnerId: TEST_RUNNER_ID,
            rootPath: "/tmp",
            relativePath: "sample.WAV",
            scope,
            mediaPreview: true,
          },
        ]);
      } else {
        await expect(queryClient.fetchQuery(preview)).rejects.toThrow("Update the host");
        expect(inputs).toHaveLength(0);
      }
    } finally {
      queryClient.clear();
    }
  },
);

describe("workspaceFileTreeQueryOptions", () => {
  test("passes the target branch to the filesystem tree host read", async () => {
    const inputs: Array<Parameters<HostClient["filesystemRefreshTree"]>[0]> = [];
    const { queryClient } = createTestClientConnection({
      client: {
        filesystemRefreshTree: async (
          input: Parameters<HostClient["filesystemRefreshTree"]>[0],
        ): Promise<WorkspaceFileTreeRefreshResult> => {
          inputs.push(input);
          return {
            kind: "snapshot",
            rootPath: "/repo",
            context: {
              rootPath: "/repo",
              gitDirectory: "/repo/.git",
              branch: "main",
              head: "head",
              targetBranch: "origin/main",
              targetRevision: "target",
              indexVersion: "index",
              sparsePolicy: "",
            },
            cursor: { viewId: "view", revision: 0 },
            entries: [],
          };
        },
      },
    });

    await queryClient.fetchQuery(
      workspaceFileTreeQueryOptions(TEST_RUNNER_ID, "/repo", "origin/main"),
    );

    expect(inputs).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        targetBranch: "origin/main",
        mode: "full",
        refreshId: expect.any(String),
      },
    ]);
  });

  for (const access of [undefined, "local"] as const) {
    test(`updates the exact text cache and invalidates only the workspace tree after save, access=${access}`, async () => {
      const { queryClient } = createTestClientConnection({
        client: {
          filesystemWriteTextFile: async (input) => ({
            kind: "text",
            ...input,
            size: input.contents.length,
            mtimeMs: 2,
            revision: "revision-2",
          }),
        },
      });
      const input: WorkspaceTextFileWriteInput = {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: "file.txt",
        contents: "saved",
        revision: "revision-1",
      };
      if (access) input.scope = { kind: access };
      const otherFileKey = filesystemQueryKeys.textFile(
        TEST_RUNNER_ID,
        "/repo",
        "file.txt",
        access ? undefined : { kind: "local" },
      );
      const treeKey = filesystemQueryKeys.treeRoot(TEST_RUNNER_ID, "/repo");
      const unrelatedKey = filesystemQueryKeys.treeRoot(TEST_RUNNER_ID, "/other");
      queryClient.setQueryData(treeKey, { rootPath: "/repo", entries: [] });
      queryClient.setQueryData(unrelatedKey, { rootPath: "/other", entries: [] });
      queryClient.setQueryData(otherFileKey, "other access mode");

      const saved = await saveTextFile(queryClient, input);

      expect(
        queryClient.getQueryData<WorkspaceTextFileWriteResult>(
          filesystemQueryKeys.textFile(
            TEST_RUNNER_ID,
            "/repo",
            "file.txt",
            access ? { kind: access } : undefined,
          ),
        ),
      ).toEqual(saved);
      expect(queryClient.getQueryState(treeKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(unrelatedKey)?.isInvalidated).toBe(false);
      expect(queryClient.getQueryData(otherFileKey)).toBe("other access mode");
    });
  }

  test("leaves the query cache unchanged when the write fails", async () => {
    const key = filesystemQueryKeys.textFile(TEST_RUNNER_ID, "/repo", "file.txt");
    const baseline: WorkspaceTextFileReadResult = {
      kind: "text",
      rootPath: "/repo",
      relativePath: "file.txt",
      contents: "before",
      size: 6,
      mtimeMs: 1,
      revision: "revision-1",
    };
    const { queryClient } = createTestClientConnection({
      client: {
        filesystemWriteTextFile: async () => {
          throw new Error("The file changed after it was loaded.");
        },
      },
    });
    queryClient.setQueryData(key, baseline);

    await expect(
      saveTextFile(queryClient, {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: "file.txt",
        contents: "draft",
        revision: "revision-1",
      }),
    ).rejects.toThrow("The file changed after it was loaded.");
    expect(queryClient.getQueryData(key)).toEqual(baseline);
  });
});

describe("workspace session file context", () => {
  const chat = { kind: "chat" as const, session: { workspaceId: "workspace", sessionId: "chat" } };

  test("tree and file reads send the session and keep entries under their directory keys", async () => {
    const treeInputs: Array<Parameters<HostClient["filesystemRefreshTree"]>[0]> = [];
    const readInputs: Array<Parameters<HostClient["filesystemReadTextFile"]>[0]> = [];
    const { queryClient } = createTestClientConnection({
      client: {
        filesystemRefreshTree: async (input) => {
          treeInputs.push(input);
          return {
            kind: "snapshot",
            rootPath: "/worktree",
            context: {
              rootPath: "/worktree",
              gitDirectory: "/repo/.git/worktrees/worktree",
              branch: "main",
              head: "head",
              targetBranch: null,
              targetRevision: null,
              indexVersion: "index",
              sparsePolicy: "",
            },
            cursor: { viewId: "view", revision: 0 },
            entries: [],
          };
        },
        filesystemReadTextFile: async (input) => {
          readInputs.push(input);
          return textResult(input.rootPath, input.relativePath);
        },
      },
    });
    const tree = workspaceFileTreeQueryOptions(TEST_RUNNER_ID, "/worktree", null, undefined, chat);
    const text = workspaceTextFileQueryOptions(TEST_RUNNER_ID, "/worktree", "a.ts", chat);
    const preview = workspaceFilePreviewQueryOptions(TEST_RUNNER_ID, "/worktree", "b.md", chat);

    await queryClient.fetchQuery(tree);
    await queryClient.fetchQuery(text);
    await queryClient.fetchQuery(preview);

    expect(treeInputs).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/worktree",
        scope: chat,
        mode: "full",
        refreshId: expect.any(String),
      },
    ]);
    expect(readInputs).toEqual([
      { runnerId: TEST_RUNNER_ID, rootPath: "/worktree", relativePath: "a.ts", scope: chat },
      { runnerId: TEST_RUNNER_ID, rootPath: "/worktree", relativePath: "b.md", scope: chat },
    ]);
    expect(tree.queryKey).not.toEqual(
      workspaceFileTreeQueryOptions(TEST_RUNNER_ID, "/worktree", null).queryKey,
    );
    expect(text.queryKey).not.toEqual(
      filesystemQueryKeys.textFile(TEST_RUNNER_ID, "/worktree", "a.ts"),
    );
    expect(tree.queryKey.slice(0, 4)).toEqual([
      ...filesystemQueryKeys.treeRoot(TEST_RUNNER_ID, "/worktree"),
    ]);
    expect(text.queryKey.slice(0, 4)).toEqual([
      ...filesystemQueryKeys.textFileRoot(TEST_RUNNER_ID, "/worktree"),
    ]);
  });

  test("a save sends the session and updates the text entry that the chat reads", async () => {
    const writes: WorkspaceTextFileWriteInput[] = [];
    const { queryClient } = createTestClientConnection({
      client: {
        filesystemWriteTextFile: async (input) => {
          writes.push(input);
          return { ...textResult(input.rootPath, input.relativePath), contents: input.contents };
        },
      },
    });
    const unscopedKey = filesystemQueryKeys.textFile(TEST_RUNNER_ID, "/worktree", "a.ts");
    queryClient.setQueryData(unscopedKey, "unscoped");

    await saveTextFile(queryClient, {
      runnerId: TEST_RUNNER_ID,
      rootPath: "/worktree",
      relativePath: "a.ts",
      contents: "saved",
      revision: "revision-1",
      scope: chat,
    });

    expect(writes[0]?.scope).toEqual(chat);
    expect(
      queryClient.getQueryData<WorkspaceTextFileReadResult>(
        workspaceTextFileQueryOptions(TEST_RUNNER_ID, "/worktree", "a.ts", chat).queryKey,
      ),
    ).toMatchObject({ contents: "saved" });
    expect(queryClient.getQueryData(unscopedKey)).toBe("unscoped");
  });

  test("incremental workspace file refreshes invalidate panel image previews and in-root local files only", async () => {
    let revision = 1;
    const { queryClient } = createTestClientConnection({
      client: {
        filesystemReadTextFile: async (input) => ({
          kind: "image",
          rootPath: input.rootPath,
          relativePath: input.relativePath,
          mime: "image/png",
          base64: revision === 1 ? "AAAA" : "BBBB",
          size: 4,
          mtimeMs: revision,
          revision: `rev-${revision}`,
        }),
      },
    });
    try {
      const panelOptions = workspaceImageFileQueryOptions(TEST_RUNNER_ID, "/repo", "shot.png");
      const inRootLocalKey = ["local-file-in-root"] as const;
      const outsideRootLocalKey = ["local-file-outside-root"] as const;

      const first = await queryClient.fetchQuery(panelOptions);
      expect(first).toMatchObject({ kind: "image", base64: "AAAA", revision: "rev-1" });
      const external = workspaceFilePreviewQueryOptions(TEST_RUNNER_ID, "/exports", "story.jpg", {
        kind: "local",
      });
      expect(await queryClient.fetchQuery(external)).toMatchObject({ revision: "rev-1" });
      await queryClient.fetchQuery({
        queryKey: inRootLocalKey,
        queryFn: async () => "in",
        staleTime: Infinity,
        meta: { localFile: { runnerId: TEST_RUNNER_ID, path: "/repo/screens/shot.png" } },
      });
      await queryClient.fetchQuery({
        queryKey: outsideRootLocalKey,
        queryFn: async () => "out",
        staleTime: Infinity,
        meta: { localFile: { runnerId: TEST_RUNNER_ID, path: "/other/shot.png" } },
      });

      revision = 2;
      expect(await queryClient.fetchQuery(panelOptions)).toBe(first);
      await refreshWorkspaceFileQueries(queryClient, TEST_RUNNER_ID, "/repo", "incremental");

      expect(queryClient.getQueryState(panelOptions.queryKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(inRootLocalKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(outsideRootLocalKey)?.isInvalidated).toBe(false);
      expect(await queryClient.fetchQuery(external)).toMatchObject({ revision: "rev-2" });
      expect(await queryClient.fetchQuery(panelOptions)).toMatchObject({
        kind: "image",
        base64: "BBBB",
        revision: "rev-2",
      });
    } finally {
      queryClient.clear();
    }
  });
});
