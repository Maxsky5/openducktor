import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  truncate,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Cause, Effect, Option } from "effect";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { HostOperationError } from "../../effect/host-errors";
import { FilesystemFileOperationError } from "../../ports/filesystem-port";
import { WorkspaceFileAccessError } from "./workspace-file-access";
import { prepareWorkspaceFileDownload } from "./workspace-file-download";
import {
  createWorkspaceTextFileService,
  MAX_WORKSPACE_TEXT_FILE_BYTES,
} from "./workspace-text-file-service";

const tempDirectories: string[] = [];

const createRoot = async (): Promise<string> => {
  const rootPath = await mkdtemp(path.join(tmpdir(), "openducktor-text-service-"));
  tempDirectories.push(rootPath);
  return rootPath;
};

const createGitPort = (
  files: string[],
  requestedPaths?: Array<string | undefined>,
): Parameters<typeof createWorkspaceTextFileService>[1] =>
  ({
    readCheckout: (root) => Effect.succeed({ root, commonDirectory: `${root}/.git` }),
    getCurrentBranch: () => Effect.succeed({ name: "main", detached: false }),
    listFiles: (_rootPath, relativePath, options?: { caseInsensitive?: boolean }) => {
      requestedPaths?.push(relativePath);
      return Effect.succeed(
        (relativePath === undefined
          ? files
          : files.filter((filePath) =>
              options?.caseInsensitive
                ? filePath.toLowerCase() === relativePath.toLowerCase()
                : filePath === relativePath,
            )
        ).map((filePath) => ({ kind: "file" as const, path: filePath })),
      );
    },
  }) satisfies Parameters<typeof createWorkspaceTextFileService>[1];

const writeError = async (
  effect: ReturnType<ReturnType<typeof createWorkspaceTextFileService>["writeTextFile"]>,
) => {
  const exit = await Effect.runPromiseExit(effect);
  expect(exit._tag).toBe("Failure");
  const failure = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
  if (Option.isNone(failure)) {
    throw new Error("Expected a typed workspace text file write failure.");
  }
  return failure.value;
};

const writeFailure = async (
  effect: ReturnType<ReturnType<typeof createWorkspaceTextFileService>["writeTextFile"]>,
) => (await writeError(effect)).failure;

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("createWorkspaceTextFileService", () => {
  test("reports why a selected local path cannot be read as a regular file", async () => {
    const rootPath = await createRoot();
    await mkdir(path.join(rootPath, "directory"));
    const service = createWorkspaceTextFileService(createFilesystemAdapter(), createGitPort([]));
    const exit = await Effect.runPromiseExit(
      service.readTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "directory",
        scope: { kind: "local" },
      }),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      const failure = Option.getOrNull(Cause.findErrorOption(exit.cause));
      expect(failure?.message).toContain("not a regular file");
      expect(failure?.message).toContain("Select a regular file");
    }
  });

  for (const relativePath of ["png", ".png", "nested/.PNG", "nested.png/jpg", "picture.avif"]) {
    test(`reads and saves text without an image extension: ${relativePath}`, async () => {
      const rootPath = await createRoot();
      const filePath = path.join(rootPath, relativePath);
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, "plain text");
      const service = createWorkspaceTextFileService(createFilesystemAdapter(), createGitPort([]));
      const input = {
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath,
        scope: { kind: "local" as const },
      };
      const loaded = await Effect.runPromise(service.readTextFile(input));
      expect(loaded.kind).toBe("text");
      if (loaded.kind !== "text") throw new Error("Expected text.");
      await Effect.runPromise(
        service.writeTextFile({ ...input, contents: "changed text", revision: loaded.revision }),
      );
      expect(await readFile(filePath, "utf8")).toBe("changed text");
    });
  }

  test("reads and saves a selected local file without Git and guards stale writes", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "report.md");
    await writeFile(filePath, "# Before\n");
    const service = createWorkspaceTextFileService(createFilesystemAdapter(), {
      readCheckout: () => Effect.die("Local access must not read Git"),
      listFiles: () => Effect.die("Local access must not list Git files"),
      getCurrentBranch: () => Effect.die("Local access must not check a branch"),
    });
    const input = {
      runnerId: TEST_RUNNER_ID,
      rootPath,
      relativePath: "report.md",
      scope: { kind: "local" as const },
    };
    const loaded = await Effect.runPromise(service.readTextFile(input));
    if (loaded.kind !== "text") throw new Error("Expected text.");
    const saved = await Effect.runPromise(
      service.writeTextFile({ ...input, contents: "# After\n", revision: loaded.revision }),
    );
    expect(await readFile(filePath, "utf8")).toBe("# After\n");
    expect(saved.revision).not.toBe(loaded.revision);
    expect(
      (
        await writeFailure(
          service.writeTextFile({ ...input, contents: "stale", revision: loaded.revision }),
        )
      ).code,
    ).toBe("stale_revision");
    expect(await readFile(filePath, "utf8")).toBe("# After\n");
  });

  test("local access still rejects traversal and symlink changes outside the selected root", async () => {
    const rootPath = await createRoot();
    const outsideRoot = await createRoot();
    await writeFile(path.join(outsideRoot, "outside.txt"), "private");
    await symlink(path.join(outsideRoot, "outside.txt"), path.join(rootPath, "link.txt"));
    const service = createWorkspaceTextFileService(createFilesystemAdapter(), createGitPort([]));
    for (const relativePath of [`../${path.basename(outsideRoot)}/outside.txt`, "link.txt"]) {
      const input = {
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath,
        scope: { kind: "local" as const },
      };
      const result = await Effect.runPromiseExit(service.readTextFile(input));
      expect(result._tag).toBe("Failure");
      const failure = await writeFailure(
        service.writeTextFile({ ...input, contents: "replace", revision: "unknown" }),
      );
      expect(["invalid_input", "path_escape"]).toContain(failure.code);
    }
    expect(await readFile(path.join(outsideRoot, "outside.txt"), "utf8")).toBe("private");
  });

  test.each([
    ["sound.MP3", "audio/mpeg"],
    ["clip.webm", "video/webm"],
  ])("only sends %s as media on a preview read", async (relativePath, mime) => {
    const rootPath = await createRoot();
    const input = { runnerId: TEST_RUNNER_ID, rootPath, relativePath };
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort([relativePath]),
    );
    const bytes = Buffer.from([1, 0, 3]);
    await writeFile(path.join(rootPath, relativePath), bytes);
    expect(await Effect.runPromise(service.readTextFile(input))).toMatchObject({
      kind: "unsupported",
      reason: "binary",
    });
    const result = await Effect.runPromise(service.readTextFile({ ...input, mediaPreview: true }));
    expect(result).toMatchObject({
      kind: "media",
      mime,
      size: 3,
    });
    if (result.kind !== "media") throw new Error("Expected media.");
    expect(
      await writeFailure(
        service.writeTextFile({ ...input, contents: "", revision: result.revision }),
      ),
    ).toMatchObject({ code: "unsupported_file" });
  });

  test("prepares a download of any listed file, empty or large, and reports a missing file", async () => {
    const rootPath = await createRoot();
    const gitPort = createGitPort(["empty.txt", "big.bin", "gone.txt"]);
    const prepare = (relativePath: string) =>
      Effect.runPromise(
        prepareWorkspaceFileDownload(createFilesystemAdapter(), gitPort, {
          runnerId: TEST_RUNNER_ID,
          rootPath,
          relativePath,
        }),
      );
    await writeFile(path.join(rootPath, "empty.txt"), "");
    await writeFile(path.join(rootPath, "big.bin"), "");
    await truncate(path.join(rootPath, "big.bin"), 2 ** 32 + 1);
    expect(await prepare("empty.txt")).toMatchObject({ relativePath: "empty.txt", size: 0 });
    const big = await prepare("big.bin");
    expect(big).toMatchObject({ size: 2 ** 32 + 1 });
    expect(big.revision).toBeTruthy();
    await expect(prepare("gone.txt")).rejects.toThrow("The file no longer exists: gone.txt");
    // A path that leaves the root fails before any probe, whether its target exists or not.
    for (const outside of ["../outside.txt", "../../etc/hosts"])
      await expect(prepare(outside)).rejects.toThrow("is outside the selected workspace root");
  });

  test("rejects empty media and reads only metadata for a multi-gigabyte file", async () => {
    const rootPath = await createRoot();
    const relativePath = "clip.mp4";
    const file = path.join(rootPath, relativePath);
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort([relativePath]),
    );
    const read = () =>
      Effect.runPromise(
        service.readTextFile({
          runnerId: TEST_RUNNER_ID,
          rootPath,
          relativePath,
          mediaPreview: true,
        }),
      );
    await writeFile(file, "");
    await expect(read()).rejects.toThrow("is empty");
    const size = 2 ** 32 + 1;
    await truncate(file, size);
    const result = await read();
    expect(result).toMatchObject({ kind: "media", size });
    expect(result).not.toHaveProperty("base64");
  });

  test("previews ignored images above the text limit, returns dimensions, and rejects text writes and oversized images", async () => {
    const rootPath = await createRoot();
    const bytes = Buffer.alloc(MAX_WORKSPACE_TEXT_FILE_BYTES + 1);
    // Write a valid 640x480 PNG IHDR header at the start of the buffer.
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
    bytes.writeUInt32BE(13, 8);
    bytes.write("IHDR", 12, "ascii");
    bytes.writeUInt32BE(640, 16);
    bytes.writeUInt32BE(480, 20);
    const relativePath = "screenshot.PNG";
    await writeFile(path.join(rootPath, relativePath), bytes);
    const service = createWorkspaceTextFileService(createFilesystemAdapter(), {
      ...createGitPort([]),
      listFiles: () => Effect.die("An image preview must not list Git files"),
    });
    const input = { runnerId: TEST_RUNNER_ID, rootPath, relativePath };
    const result = await Effect.runPromise(service.readTextFile(input));
    expect(result.kind).toBe("image");
    if (result.kind !== "image") throw new Error("Expected image.");
    expect(result.mime).toBe("image/png");
    expect(result.width).toBe(640);
    expect(result.height).toBe(480);
    expect(Buffer.from(result.base64, "base64")).toEqual(bytes);
    expect(
      (
        await writeFailure(
          service.writeTextFile({ ...input, contents: "text", revision: result.revision }),
        )
      ).code,
    ).toBe("unsupported_file");
    await writeFile(path.join(rootPath, relativePath), Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(await Effect.runPromise(service.readTextFile(input))).toMatchObject({
      kind: "unsupported",
      reason: "too_large",
    });
  });

  test("reads a revision and returns a new authoritative revision after an exact save", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const requestedPaths: Array<string | undefined> = [];
    const gitPort = {
      ...createGitPort(["file.txt"], requestedPaths),
      getCurrentBranch: () => Effect.die("Unexpected branch read"),
    };
    const service = createWorkspaceTextFileService(createFilesystemAdapter(), gitPort);
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const saved = await Effect.runPromise(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "after\n",
        revision: loaded.revision,
      }),
    );

    expect(await readFile(filePath, "utf8")).toBe("after\n");
    expect(saved).toMatchObject({ contents: "after\n", size: 6 });
    expect(saved.revision).not.toBe(loaded.revision);
    expect(requestedPaths).toEqual(["file.txt"]);
  });

  test("a preview of an unlisted file does not grant write access", async () => {
    const rootPath = await createRoot();
    await writeFile(path.join(rootPath, "selected.txt"), "selected");
    const requestedPaths: Array<string | undefined> = [];
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort([], requestedPaths),
    );

    const input = { runnerId: TEST_RUNNER_ID, rootPath, relativePath: "selected.txt" };
    const loaded = await Effect.runPromise(service.readTextFile(input));
    if (loaded.kind !== "text") throw new Error("Expected text.");
    expect(requestedPaths).toEqual([]);
    const failure = await writeFailure(
      service.writeTextFile({ ...input, contents: "draft", revision: loaded.revision }),
    );
    expect(failure.code).toBe("unavailable_file");
    expect(requestedPaths).toEqual(["selected.txt"]);
    expect(await readFile(path.join(rootPath, "selected.txt"), "utf8")).toBe("selected");
  });

  test("uses filesystem semantics when the canonical path case differs", async () => {
    const rootPath = await createRoot();
    const directoryPath = path.join(rootPath, "src");
    const requestedPath = path.join(directoryPath, "File.ts");
    const canonicalPath = path.join(directoryPath, "file.ts");
    await mkdir(directoryPath);
    await writeFile(canonicalPath, "content");
    const requestedPaths: Array<string | undefined> = [];
    const filesystem = createFilesystemAdapter();
    const service = createWorkspaceTextFileService(
      {
        ...filesystem,
        canonicalize: (inputPath) =>
          inputPath === requestedPath
            ? Effect.succeed(canonicalPath)
            : filesystem.canonicalize(inputPath),
        relative: (from, to) =>
          from.toLowerCase() === to.toLowerCase() ? "" : filesystem.relative(from, to),
      },
      createGitPort(["src/File.ts"], requestedPaths),
    );

    const input = { runnerId: TEST_RUNNER_ID, rootPath, relativePath: "src/File.ts" };
    const loaded = await Effect.runPromise(service.readTextFile(input));
    expect(loaded).toMatchObject({ kind: "text", contents: "content" });
    if (loaded.kind !== "text") throw new Error("Expected text.");
    await Effect.runPromise(
      service.writeTextFile({ ...input, contents: "new", revision: loaded.revision }),
    );
    expect(requestedPaths).toEqual(["src/File.ts"]);
  });

  test("checks the selected path and its contained symlink target only on save", async () => {
    const rootPath = await createRoot();
    await writeFile(path.join(rootPath, "target.txt"), "target");
    await symlink("target.txt", path.join(rootPath, "link.txt"));
    const requestedPaths: Array<string | undefined> = [];
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["link.txt", "target.txt"], requestedPaths),
    );

    const input = { runnerId: TEST_RUNNER_ID, rootPath, relativePath: "link.txt" };
    const loaded = await Effect.runPromise(service.readTextFile(input));
    expect(loaded).toMatchObject({ kind: "text", contents: "target" });
    if (loaded.kind !== "text") throw new Error("Expected text.");
    await Effect.runPromise(
      service.writeTextFile({ ...input, contents: "new", revision: loaded.revision }),
    );
    expect(requestedPaths).toEqual(["link.txt", "target.txt"]);
  });

  test("uses filesystem semantics for a symlink target with different index casing", async () => {
    const rootPath = await createRoot();
    await writeFile(path.join(rootPath, "target.txt"), "target");
    await symlink("target.txt", path.join(rootPath, "link.txt"));
    const requestedPaths: Array<string | undefined> = [];
    const filesystem = createFilesystemAdapter();
    const service = createWorkspaceTextFileService(
      {
        ...filesystem,
        relative: (from, to) =>
          from.toLowerCase() === to.toLowerCase() ? "" : filesystem.relative(from, to),
      },
      createGitPort(["link.txt", "Target.txt"], requestedPaths),
    );

    const input = { runnerId: TEST_RUNNER_ID, rootPath, relativePath: "link.txt" };
    const loaded = await Effect.runPromise(service.readTextFile(input));
    expect(loaded).toMatchObject({ kind: "text", contents: "target" });
    if (loaded.kind !== "text") throw new Error("Expected text.");
    await Effect.runPromise(
      service.writeTextFile({ ...input, contents: "new", revision: loaded.revision }),
    );
    expect(requestedPaths).toEqual(["link.txt", "target.txt"]);
  });

  test("preserves a UTF-8 BOM when saving edited contents", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    await writeFile(filePath, new Uint8Array([...bom, ...new TextEncoder().encode("before")]));
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const saved = await Effect.runPromise(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: loaded.contents.replace("before", "after"),
        revision: loaded.revision,
      }),
    );

    expect(new Uint8Array(await readFile(filePath))).toEqual(
      new Uint8Array([...bom, ...new TextEncoder().encode("after")]),
    );
    expect(saved.contents).toBe("\ufeffafter");
  });

  test("accepts an exact one MiB draft", async () => {
    const rootPath = await createRoot();
    await writeFile(path.join(rootPath, "file.txt"), "before");
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");
    const contents = "a".repeat(MAX_WORKSPACE_TEXT_FILE_BYTES);

    const saved = await Effect.runPromise(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents,
        revision: loaded.revision,
      }),
    );

    expect(saved.size).toBe(MAX_WORKSPACE_TEXT_FILE_BYTES);
  });

  test("rejects a stale revision and keeps an external edit", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");
    await writeFile(filePath, "external");

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "draft",
        revision: loaded.revision,
      }),
    );

    expect(failure.code).toBe("stale_revision");
    expect(await readFile(filePath, "utf8")).toBe("external");
  });

  test("rejects a save when the branch changes but the file revision stays the same", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "same contents");
    let branch = "main";
    const gitPort = {
      ...createGitPort(["file.txt"]),
      getCurrentBranch: () => Effect.succeed({ name: branch, detached: false }),
    };
    const service = createWorkspaceTextFileService(createFilesystemAdapter(), gitPort);
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    branch = "feature";
    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "draft",
        revision: loaded.revision,
        expectedBranch: "branch:main",
      }),
    );

    expect(failure.code).toBe("stale_revision");
    expect(failure.message).toContain("branch changed");
    expect(await readFile(filePath, "utf8")).toBe("same contents");
  });

  test("keeps the file when the host cannot check its branch", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const gitPort = {
      ...createGitPort(["file.txt"]),
      getCurrentBranch: () =>
        Effect.fail(
          new HostOperationError({ operation: "git.currentBranch", message: "Git is unavailable" }),
        ),
    };
    const service = createWorkspaceTextFileService(createFilesystemAdapter(), gitPort);
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "draft",
        revision: loaded.revision,
        expectedBranch: "branch:main",
      }),
    );

    expect(failure.code).toBe("io_failure");
    expect(failure.message).toContain("Git is unavailable");
    expect(await readFile(filePath, "utf8")).toBe("before");
  });

  test("rejects same-content regular-file and symbolic-link swaps at final validation", async () => {
    for (const swapType of ["regular", "symlink"] as const) {
      const rootPath = await createRoot();
      const outsideRoot = await createRoot();
      const filePath = path.join(rootPath, "file.txt");
      const originalPath = path.join(rootPath, "original.txt");
      const outsidePath = path.join(outsideRoot, "outside.txt");
      await writeFile(filePath, "same contents");
      await writeFile(outsidePath, "same contents");
      const filesystem = createFilesystemAdapter();
      const service = createWorkspaceTextFileService(
        {
          ...filesystem,
          replaceFileBytes: (input) =>
            Effect.gen(function* () {
              yield* Effect.tryPromise({
                try: async () => {
                  await rename(filePath, originalPath);
                  if (swapType === "regular") {
                    await writeFile(filePath, "same contents");
                  } else {
                    await symlink(outsidePath, filePath);
                  }
                },
                catch: (cause) =>
                  new FilesystemFileOperationError({
                    code: "io_failure",
                    operation: "replace",
                    path: filePath,
                    message: "Failed to prepare the commit race fixture.",
                    cause,
                  }),
              });
              return yield* filesystem.replaceFileBytes(input);
            }),
        },
        createGitPort(["file.txt"]),
      );
      const loaded = await Effect.runPromise(
        service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
      );
      if (loaded.kind !== "text") throw new Error("Expected text.");

      const failure = await writeFailure(
        service.writeTextFile({
          runnerId: TEST_RUNNER_ID,
          rootPath,
          relativePath: "file.txt",
          contents: "draft",
          revision: loaded.revision,
        }),
      );

      expect(["stale_revision", "unavailable_file"]).toContain(failure.code);
      expect(await readFile(originalPath, "utf8")).toBe("same contents");
      if (swapType === "regular") {
        expect(await readFile(filePath, "utf8")).toBe("same contents");
      } else {
        expect(await readFile(outsidePath, "utf8")).toBe("same contents");
      }
    }
  });

  test("rejects a parent-directory pivot to the original file at final validation", async () => {
    const rootPath = await createRoot();
    const outsideRoot = await createRoot();
    const parentPath = path.join(rootPath, "nested");
    const movedParentPath = path.join(outsideRoot, "nested");
    const filePath = path.join(parentPath, "file.txt");
    await mkdir(parentPath);
    await writeFile(filePath, "same contents");
    const filesystem = createFilesystemAdapter();
    const service = createWorkspaceTextFileService(
      {
        ...filesystem,
        replaceFileBytes: (input) =>
          Effect.gen(function* () {
            yield* Effect.tryPromise({
              try: async () => {
                await rename(parentPath, movedParentPath);
                await symlink(movedParentPath, parentPath);
              },
              catch: (cause) =>
                new FilesystemFileOperationError({
                  code: "io_failure",
                  operation: "replace",
                  path: filePath,
                  message: "Failed to prepare the parent pivot fixture.",
                  cause,
                }),
            });
            return yield* filesystem.replaceFileBytes(input);
          }),
      },
      createGitPort(["nested/file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "nested/file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "nested/file.txt",
        contents: "draft",
        revision: loaded.revision,
      }),
    );

    expect(failure.code).toBe("unavailable_file");
    expect(await readFile(path.join(movedParentPath, "file.txt"), "utf8")).toBe("same contents");
  });

  test("rejects oversized or binary draft contents without changing the file", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const oversized = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "a".repeat(MAX_WORKSPACE_TEXT_FILE_BYTES + 1),
        revision: loaded.revision,
      }),
    );
    const binary = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "a\0b",
        revision: loaded.revision,
      }),
    );
    const lateBinary = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: `${"a".repeat(8192)}\0b`,
        revision: loaded.revision,
      }),
    );

    expect(oversized.code).toBe("unsupported_file");
    expect(binary.code).toBe("unsupported_file");
    expect(lateBinary.code).toBe("unsupported_file");
    expect(await readFile(filePath, "utf8")).toBe("before");
  });

  test("rejects draft contents that cannot round trip through UTF-8", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "\ud800",
        revision: loaded.revision,
      }),
    );

    expect(failure.code).toBe("unsupported_file");
    expect(await readFile(filePath, "utf8")).toBe("before");
  });

  test("rejects a draft whose string length exceeds the byte limit before encoding", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const error = await writeError(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "\ud800".repeat(MAX_WORKSPACE_TEXT_FILE_BYTES + 1),
        revision: loaded.revision,
      }),
    );

    expect(error.failure).toMatchObject({
      code: "unsupported_file",
      message: `File contents exceed the ${MAX_WORKSPACE_TEXT_FILE_BYTES}-byte edit limit.`,
    });
    expect(await readFile(filePath, "utf8")).toBe("before");
  });

  test("reports a stale revision before classifying changed current contents", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");
    await writeFile(filePath, new Uint8Array([0x61, 0, 0x62]));

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "draft",
        revision: loaded.revision,
      }),
    );

    expect(failure.code).toBe("stale_revision");
  });

  test("rejects unlisted, missing, and escaping files without creating a target", async () => {
    const rootPath = await createRoot();
    const outsideRoot = await createRoot();
    const outsidePath = path.join(outsideRoot, "outside.txt");
    await writeFile(outsidePath, "outside");
    await symlink(outsidePath, path.join(rootPath, "link.txt"));
    const unlistedService = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort([]),
    );
    const linkedService = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["link.txt"]),
    );

    const unlisted = await writeFailure(
      unlistedService.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "missing.txt",
        contents: "draft",
        revision: "revision",
      }),
    );
    const escapingError = await writeError(
      linkedService.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "link.txt",
        contents: "draft",
        revision: "revision",
      }),
    );
    const escaping = escapingError.failure;

    expect(unlisted.code).toBe("unavailable_file");
    expect(escaping.code).toBe("path_escape");
    expect(escapingError.cause).toBeInstanceOf(WorkspaceFileAccessError);
    expect(escapingError.cause).toMatchObject({ code: "path_escape" });
    expect(await readFile(outsidePath, "utf8")).toBe("outside");
  });

  test("rejects traversal, absolute paths, and directory targets", async () => {
    const rootPath = await createRoot();
    await mkdir(path.join(rootPath, "directory"));
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["directory"]),
    );

    const traversal = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "../outside.txt",
        contents: "draft",
        revision: "revision",
      }),
    );
    const absolute = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: path.join(rootPath, "absolute.txt"),
        contents: "draft",
        revision: "revision",
      }),
    );
    const directory = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "directory",
        contents: "draft",
        revision: "revision",
      }),
    );

    expect(traversal.code).toBe("unavailable_file");
    expect(absolute.code).toBe("invalid_input");
    expect(directory.code).toBe("unavailable_file");
  });

  test("rejects binary, invalid UTF-8, and oversized current files", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    const filesystem = createFilesystemAdapter();
    const service = createWorkspaceTextFileService(filesystem, createGitPort(["file.txt"]));
    const cases = [
      new Uint8Array([0x61, 0, 0x62]),
      new Uint8Array([0xc3, 0x28]),
      new Uint8Array(MAX_WORKSPACE_TEXT_FILE_BYTES + 1).fill(0x61),
    ];

    for (const bytes of cases) {
      await writeFile(filePath, bytes);
      const current = await Effect.runPromise(
        filesystem.readFileSnapshot(filePath, MAX_WORKSPACE_TEXT_FILE_BYTES + 1),
      );
      const failure = await writeFailure(
        service.writeTextFile({
          runnerId: TEST_RUNNER_ID,
          rootPath,
          relativePath: "file.txt",
          contents: "draft",
          revision: current.revision,
        }),
      );
      expect(failure.code).toBe("unsupported_file");
      expect(new Uint8Array(await readFile(filePath))).toEqual(bytes);
    }
  });

  test("does not recreate a file that is deleted or moved after loading", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    const movedPath = path.join(rootPath, "moved.txt");
    await writeFile(filePath, "before");
    const service = createWorkspaceTextFileService(
      createFilesystemAdapter(),
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");
    await rename(filePath, movedPath);

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "draft",
        revision: loaded.revision,
      }),
    );

    expect(failure.code).toBe("unavailable_file");
    expect(await readFile(movedPath, "utf8")).toBe("before");
  });

  test("maps write permission failures without changing the draft baseline", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const filesystem = createFilesystemAdapter();
    const service = createWorkspaceTextFileService(
      {
        ...filesystem,
        replaceFileBytes: ({ path: targetPath }) =>
          Effect.fail(
            new FilesystemFileOperationError({
              code: "permission_denied",
              operation: "replace",
              path: targetPath,
              message: "Permission denied.",
            }),
          ),
      },
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "draft",
        revision: loaded.revision,
      }),
    );

    expect(failure.code).toBe("permission_denied");
    expect(await readFile(filePath, "utf8")).toBe("before");
  });

  test("maps write I/O failures without reporting success", async () => {
    const rootPath = await createRoot();
    const filePath = path.join(rootPath, "file.txt");
    await writeFile(filePath, "before");
    const filesystem = createFilesystemAdapter();
    const service = createWorkspaceTextFileService(
      {
        ...filesystem,
        replaceFileBytes: ({ path: targetPath }) =>
          Effect.fail(
            new FilesystemFileOperationError({
              code: "io_failure",
              operation: "replace",
              path: targetPath,
              message: "Disk write failed.",
            }),
          ),
      },
      createGitPort(["file.txt"]),
    );
    const loaded = await Effect.runPromise(
      service.readTextFile({ runnerId: TEST_RUNNER_ID, rootPath, relativePath: "file.txt" }),
    );
    if (loaded.kind !== "text") throw new Error("Expected text.");

    const failure = await writeFailure(
      service.writeTextFile({
        runnerId: TEST_RUNNER_ID,
        rootPath,
        relativePath: "file.txt",
        contents: "draft",
        revision: loaded.revision,
      }),
    );

    expect(failure.code).toBe("io_failure");
    expect(await readFile(filePath, "utf8")).toBe("before");
  });
});
