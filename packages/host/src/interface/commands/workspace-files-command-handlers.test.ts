import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, test } from "bun:test";
import type { WorkspaceTextFileWriteInput } from "@openducktor/contracts";
import { Effect } from "effect";
import type { WorkspaceFilesService } from "../../application/filesystem/workspace-files-service";
import { createEffectHostCommandRouter } from "../router/host-command-router";
import { createWorkspaceFilesCommandHandlers } from "./workspace-files-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

describe("createWorkspaceFilesCommandHandlers", () => {
  test("validates the incremental cursor before dispatching the refresh", async () => {
    let reads = 0;
    const service: WorkspaceFilesService = {
      dispose: () => Effect.void,
      listTree: () => Effect.die("Unexpected full read"),
      readTextFile: () => Effect.die("Unexpected text read"),
      prepareDownload: () => Effect.die("Unexpected download"),
      writeTextFile: () => Effect.die("Unexpected write"),
      refreshTree: (input) => {
        reads += 1;
        expect(input.rootPath).toBe(" /repo ");
        return Effect.succeed({ kind: "reset_required", reason: "missing_view" });
      },
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createWorkspaceFilesCommandHandlers(service),
    });
    const input = {
      runnerId: TEST_RUNNER_ID,
      rootPath: " /repo ",
      mode: "incremental",
      refreshId: "read",
    } as const;
    await expect(
      Effect.runPromise(router.dispatch("filesystem_refresh_tree", input)),
    ).rejects.toThrow("invalid");
    expect(reads).toBe(0);
    expect(
      await Effect.runPromise(
        invokeHostCommand(router, "filesystem_refresh_tree", {
          ...input,
          base: { viewId: "view", revision: 0 },
        }),
      ),
    ).toEqual({ kind: "reset_required", reason: "missing_view" });
    expect(reads).toBe(1);
  });

  test("preserves significant whitespace in workspace root paths", async () => {
    const receivedRootPaths: string[] = [];
    const service: WorkspaceFilesService = {
      dispose: () => Effect.void,
      refreshTree: () => Effect.die("Unexpected refreshTree"),
      listTree: (input) => {
        receivedRootPaths.push(input.rootPath);
        return Effect.succeed({ rootPath: input.rootPath, entries: [] });
      },
      prepareDownload: () => Effect.die("Unexpected download"),
      readTextFile: (input) => {
        receivedRootPaths.push(input.rootPath);
        return Effect.succeed({
          kind: "text",
          rootPath: input.rootPath,
          relativePath: input.relativePath,
          contents: "ok",
          size: 2,
          mtimeMs: null,
          revision: "revision-1",
        });
      },
      writeTextFile: () => Effect.die("not used"),
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createWorkspaceFilesCommandHandlers(service),
    });

    await Effect.runPromise(
      invokeHostCommand(router, "filesystem_list_tree", {
        runnerId: TEST_RUNNER_ID,
        rootPath: " /repo ",
      }),
    );
    await Effect.runPromise(
      invokeHostCommand(router, "filesystem_read_text_file", {
        runnerId: TEST_RUNNER_ID,
        rootPath: " /repo ",
        relativePath: "README.md",
      }),
    );

    expect(receivedRootPaths).toEqual([" /repo ", " /repo "]);
  });

  test("preserves significant whitespace in relative file paths", async () => {
    const receivedRelativePaths: string[] = [];
    const receivedScopes: unknown[] = [];
    const service: WorkspaceFilesService = {
      dispose: () => Effect.void,
      refreshTree: () => Effect.die("Unexpected refreshTree"),
      listTree: () => Effect.die("not used"),
      prepareDownload: () => Effect.die("Unexpected download"),
      readTextFile: (input) => {
        receivedRelativePaths.push(input.relativePath);
        receivedScopes.push(input.scope);
        return Effect.succeed({
          kind: "text",
          rootPath: input.rootPath,
          relativePath: input.relativePath,
          contents: "ok",
          size: 2,
          mtimeMs: null,
          revision: "revision-1",
        });
      },
      writeTextFile: () => Effect.die("not used"),
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createWorkspaceFilesCommandHandlers(service),
    });

    await Effect.runPromise(
      invokeHostCommand(router, "filesystem_read_text_file", {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: " padded.ts ",
        scope: { kind: "local" },
      }),
    );

    expect(receivedRelativePaths).toEqual([" padded.ts "]);
    expect(receivedScopes).toEqual([{ kind: "local" }]);
    const invalid = await Effect.runPromiseExit(
      router.dispatch("filesystem_read_text_file", {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: "file.ts",
        scope: { kind: "unrestricted" },
      }),
    );
    expect(invalid._tag).toBe("Failure");
    expect(receivedRelativePaths).toHaveLength(1);
  });

  test("routes a strict text file write input and returns the authoritative result", async () => {
    const received: WorkspaceTextFileWriteInput[] = [];
    const service: WorkspaceFilesService = {
      dispose: () => Effect.void,
      refreshTree: () => Effect.die("Unexpected refreshTree"),
      listTree: () => Effect.die("not used"),
      readTextFile: () => Effect.die("not used"),
      prepareDownload: () => Effect.die("Unexpected download"),
      writeTextFile: (input) => {
        received.push(input);
        return Effect.succeed({
          kind: "text",
          rootPath: input.rootPath,
          relativePath: input.relativePath,
          contents: input.contents,
          size: input.contents.length,
          mtimeMs: 2,
          revision: "revision-2",
        });
      },
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createWorkspaceFilesCommandHandlers(service),
    });

    const result = await Effect.runPromise(
      invokeHostCommand(router, "filesystem_write_text_file", {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: "file.txt",
        contents: "saved",
        revision: "revision-1",
      }),
    );

    expect(received).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: "file.txt",
        contents: "saved",
        revision: "revision-1",
      },
    ]);
    expect(result).toMatchObject({ contents: "saved", revision: "revision-2" });
  });

  test("rejects invalid write input before calling the service", async () => {
    const received: WorkspaceTextFileWriteInput[] = [];
    const service: WorkspaceFilesService = {
      dispose: () => Effect.void,
      refreshTree: () => Effect.die("Unexpected refreshTree"),
      listTree: () => Effect.die("not used"),
      readTextFile: () => Effect.die("not used"),
      prepareDownload: () => Effect.die("Unexpected download"),
      writeTextFile: (input) => {
        received.push(input);
        return Effect.die("invalid input reached the service");
      },
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createWorkspaceFilesCommandHandlers(service),
    });

    const exit = await Effect.runPromiseExit(
      router.dispatch("filesystem_write_text_file", {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: "file.txt",
        contents: "saved",
      }),
    );

    expect(exit._tag).toBe("Failure");
    expect(received).toEqual([]);
    expect(String(exit)).toContain("HostValidationError");
    expect(String(exit)).toContain("filesystem_write_text_file input is invalid");
  });
});
