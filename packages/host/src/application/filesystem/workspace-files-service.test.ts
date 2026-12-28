import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { posix } from "node:path";
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { FileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { FilesystemPort, FilesystemStats } from "../../ports/filesystem-port";
import type { GitChangedFile, GitFileListEntry, GitFileStatus } from "../../ports/git-port";
import { createWorkspaceFilesService } from "./workspace-files-service";

const readInput = (relativePath: string) => ({
  runnerId: TEST_RUNNER_ID,
  rootPath: "/repo",
  relativePath,
});

type FakeFilesystemInput = {
  canonical?: Record<string, string>;
  relative?: (from: string, to: string) => string;
  readLimits?: number[];
  statOptions?: Array<{ followSymbolicLinks: boolean; path: string }>;
  stats?: Record<string, FilesystemStats>;
  files?: Record<string, Uint8Array>;
};

const revisionForBytes = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const hostOperationError = (message: string): HostOperationError =>
  new HostOperationError({ operation: "workspace-files-test", message });

const createFakeFilesystem = ({
  canonical = {},
  relative,
  readLimits,
  statOptions,
  stats = {},
  files = {},
}: FakeFilesystemInput = {}): FilesystemPort => ({
  extension: posix.extname,
  homeDirectory: () => "/home/dev",
  canonicalize: (path) => Effect.succeed(canonical[path] ?? path),
  readDirectory: () => Effect.succeed([]),
  readFileBytes: () => Effect.die("Unexpected readFileBytes call"),
  readFileSnapshot: (path, maxBytes) => {
    readLimits?.push(maxBytes);
    const value = files[path];
    const metadata = stats[path];
    if (!value || !metadata) return Effect.die(`Missing file ${path}`);
    const bytes = value.slice(0, maxBytes);
    return Effect.succeed({
      bytes,
      isFile: metadata.isFile ?? !metadata.isDirectory,
      size: Math.max(metadata.size ?? 0, bytes.byteLength),
      mtimeMs: metadata.mtimeMs ?? null,
      revision: revisionForBytes(bytes),
    });
  },
  replaceFileBytes: () => Effect.die("Unexpected replaceFileBytes call"),
  stat: (path, options) => {
    statOptions?.push({ followSymbolicLinks: options?.followSymbolicLinks ?? true, path });
    const value = stats[path];
    return value ? Effect.succeed(value) : Effect.fail(hostOperationError(`Missing stat ${path}`));
  },
  exists: () => Effect.succeed(true),
  join: (...paths) => paths.join("/").replaceAll(/\/+/g, "/"),
  parent: (path) => path.split("/").slice(0, -1).join("/") || null,
  relative:
    relative ??
    ((from, to) => {
      if (to === from) return "";
      return to.startsWith(`${from}/`) ? to.slice(from.length + 1) : `../${to}`;
    }),
});

const createFakeGitPort = ({
  isRepository = true,
  repositoryRoot = "/repo",
  files = [],
  statuses = [],
  diffs = [],
  changedFiles,
  directories = [],
  worktreeDirectories = [],
}: {
  isRepository?: boolean;
  repositoryRoot?: string;
  files?: string[];
  statuses?: GitFileStatus[];
  diffs?: FileDiff[];
  changedFiles?: GitChangedFile[];
  directories?: string[];
  worktreeDirectories?: string[];
} = {}): Parameters<typeof createWorkspaceFilesService>[1] => ({
  getFileTreeContext: () => Effect.die("Unexpected getFileTreeContext"),
  listFileRegions: () => Effect.die("Unexpected listFileRegions"),
  readCheckout: () =>
    Effect.succeed(
      isRepository ? { root: repositoryRoot, commonDirectory: `${repositoryRoot}/.git` } : null,
    ),
  getCurrentBranch: () => Effect.succeed({ name: "main", detached: false }),
  getRepositoryRoot: () => Effect.succeed(repositoryRoot),
  listFiles: (_rootPath, relativePath) =>
    Effect.succeed(
      files
        .filter((path) => relativePath === undefined || path === relativePath)
        .map((path) => {
          const entry: GitFileListEntry = {
            kind: directories.includes(path) ? "directory" : "file",
            path,
          };
          if (worktreeDirectories.includes(path)) {
            entry.worktreeKind = "directory";
          }
          return entry;
        }),
    ),
  getStatus: () => Effect.succeed(statuses),
  listChangedFiles: () =>
    Effect.succeed(changedFiles ?? diffs.map((diff) => ({ path: diff.file, status: diff.type }))),
});

const encoder = new TextEncoder();

describe("createWorkspaceFilesService", () => {
  test("lists git-tracked files, parent directories, and compatible git status", async () => {
    const statOptions: Array<{ followSymbolicLinks: boolean; path: string }> = [];
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        statOptions,
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["src/util/helpers.ts", "README.md", "src/index.ts"],
        statuses: [{ path: "src/index.ts", status: "modified", staged: false }],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toContainEqual({
      path: "src",
      kind: "directory",
      size: null,
      mtimeMs: null,
      gitStatus: null,
    });
    expect(tree.entries).toContainEqual({
      path: "src/index.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "modified",
    });
    expect(statOptions).toEqual([{ path: "/repo", followSymbolicLinks: true }]);
  });

  test("keeps deleted tracked files from failing the whole tree", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["README.md", "src/deleted.ts"],
        statuses: [{ path: "src/deleted.ts", status: "deleted", staged: false }],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toContainEqual({
      path: "src/deleted.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "deleted",
    });
    expect(tree.entries).toContainEqual({
      path: "README.md",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: null,
    });
  });

  test("marks target-branch diff files even when the worktree is clean", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["apps/api/src/lib/auth.ts", "apps/web/src/components/LandingPage.tsx"],
        diffs: [
          {
            file: "apps/api/src/lib/auth.ts",
            type: "modified",
            additions: 2,
            deletions: 1,
            diff: "",
          },
          {
            file: "apps/web/src/components/LandingPage.tsx",
            type: "modified",
            additions: 4,
            deletions: 1,
            diff: "",
          },
        ],
      }),
    );

    const tree = await Effect.runPromise(
      service.listTree({ rootPath: "/repo", targetBranch: "origin/main" }),
    );

    expect(tree.entries).toContainEqual({
      path: "apps/api/src/lib/auth.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "modified",
    });
    expect(tree.entries).toContainEqual({
      path: "apps/web/src/components/LandingPage.tsx",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "modified",
    });
  });

  test("skips non-materialized target changes while preserving deletions", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["src/visible.ts"],
        changedFiles: [
          { path: "src/skipped.ts", status: "modified" },
          { path: "src/deleted.ts", status: "deleted" },
        ],
      }),
    );

    const tree = await Effect.runPromise(
      service.listTree({ rootPath: "/repo", targetBranch: "origin/main" }),
    );

    expect(tree.entries.map((entry) => entry.path)).not.toContain("src/skipped.ts");
    expect(tree.entries).toContainEqual({
      path: "src/deleted.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "deleted",
    });
  });

  test("normalizes repository-relative changes to a nested workspace root", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo/packages/host": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        repositoryRoot: "/repo",
        files: ["src/status.ts", "src/target.ts"],
        statuses: [
          { path: "packages/host/src/status.ts", status: "modified", staged: false },
          { path: "packages/frontend/src/outside.ts", status: "modified", staged: false },
        ],
        changedFiles: [
          { path: "packages/host/src/target.ts", status: "modified" },
          { path: "packages/frontend/src/outside.ts", status: "modified" },
        ],
      }),
    );

    const tree = await Effect.runPromise(
      service.listTree({ rootPath: "/repo/packages/host", targetBranch: "origin/main" }),
    );

    expect(tree.entries).toContainEqual({
      path: "src/status.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "modified",
    });
    expect(tree.entries).toContainEqual({
      path: "src/target.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "modified",
    });
    expect(tree.entries.map((entry) => entry.path)).not.toContain(
      "packages/frontend/src/outside.ts",
    );
  });

  test("shows a live rename leaving a nested workspace root as a deletion", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo/packages/host": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        repositoryRoot: "/repo",
        statuses: [
          {
            path: "packages/frontend/src/moved.ts",
            originalPath: "packages/host/src/moved.ts",
            status: "renamed",
            staged: true,
          },
        ],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo/packages/host" }));

    expect(tree.entries).toContainEqual({
      path: "src/moved.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "deleted",
    });
  });

  test("shows a target rename leaving a nested workspace root as a deletion", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo/packages/host": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        repositoryRoot: "/repo",
        changedFiles: [
          {
            path: "packages/frontend/src/moved.ts",
            originalPath: "packages/host/src/moved.ts",
            status: "renamed",
          },
        ],
      }),
    );

    const tree = await Effect.runPromise(
      service.listTree({ rootPath: "/repo/packages/host", targetBranch: "origin/main" }),
    );

    expect(tree.entries).toContainEqual({
      path: "src/moved.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "deleted",
    });
  });

  test("reads a contained text file", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
          "/repo/src/index.ts": { isDirectory: false, isFile: true, size: 18, mtimeMs: 20 },
        },
        files: {
          "/repo/src/index.ts": encoder.encode("console.log('ok');"),
        },
      }),
      createFakeGitPort({ files: ["src/index.ts"] }),
    );

    await expect(
      Effect.runPromise(service.readTextFile(readInput("src/index.ts"))),
    ).resolves.toMatchObject({
      kind: "text",
      rootPath: "/repo",
      relativePath: "src/index.ts",
      contents: "console.log('ok');",
      size: 18,
      mtimeMs: 20,
    });
  });

  test("preserves significant whitespace in relative file paths", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
          "/repo/ padded.ts ": { isDirectory: false, isFile: true, size: 2, mtimeMs: 20 },
        },
        files: {
          "/repo/ padded.ts ": encoder.encode("ok"),
        },
      }),
      createFakeGitPort({ files: [" padded.ts "] }),
    );

    await expect(
      Effect.runPromise(service.readTextFile(readInput(" padded.ts "))),
    ).resolves.toMatchObject({
      kind: "text",
      relativePath: " padded.ts ",
      contents: "ok",
    });
  });

  test("reports binary files as unsupported", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
          "/repo/image.bin": { isDirectory: false, isFile: true, size: 3, mtimeMs: 20 },
        },
        files: {
          "/repo/image.bin": new Uint8Array([0x66, 0, 0x6f]),
        },
      }),
      createFakeGitPort({ files: ["image.bin"] }),
    );

    await expect(
      Effect.runPromise(service.readTextFile(readInput("image.bin"))),
    ).resolves.toMatchObject({
      kind: "unsupported",
      rootPath: "/repo",
      relativePath: "image.bin",
      reason: "binary",
      message: "Binary files cannot be previewed as text.",
      size: 3,
      mtimeMs: 20,
    });
  });

  test("bounds the actual file read when the file grows after stat", async () => {
    const readLimits: number[] = [];
    const grownContents = new Uint8Array(1024 * 1024 + 1).fill(0x61);
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        readLimits,
        stats: {
          "/repo": { isDirectory: true },
          "/repo/growing.txt": { isDirectory: false, isFile: true, size: 18, mtimeMs: 20 },
        },
        files: {
          "/repo/growing.txt": grownContents,
        },
      }),
      createFakeGitPort({ files: ["growing.txt"] }),
    );

    await expect(
      Effect.runPromise(service.readTextFile(readInput("growing.txt"))),
    ).resolves.toMatchObject({
      kind: "unsupported",
      reason: "too_large",
      size: 1024 * 1024 + 1,
    });
    expect(readLimits).toEqual([1024 * 1024 + 1]);
  });

  test("rejects file paths outside the selected root", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        canonical: {
          "/repo/../secret.txt": "/secret.txt",
        },
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({ files: ["../secret.txt"] }),
    );

    await expect(
      Effect.runPromise(service.readTextFile(readInput("../secret.txt"))),
    ).rejects.toThrow("outside the selected workspace root");
  });

  test("previews and downloads an ignored file without adding it to the tree", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
          "/repo/.env": { isDirectory: false, isFile: true, size: 12, mediaRevision: "v1" },
        },
        files: {
          "/repo/.env": encoder.encode("SECRET=value"),
        },
      }),
      createFakeGitPort({ files: ["README.md"] }),
    );

    const input = readInput(".env");
    const tree = await Effect.runPromise(service.listTree({ rootPath: input.rootPath }));
    expect(tree.entries.map((entry) => entry.path)).toEqual(["README.md"]);
    await expect(Effect.runPromise(service.readTextFile(input))).resolves.toMatchObject({
      kind: "text",
      contents: "SECRET=value",
    });
    await expect(Effect.runPromise(service.prepareDownload(input))).resolves.toMatchObject({
      relativePath: ".env",
      size: 12,
      revision: "v1",
    });
  });

  test("previews and downloads a contained symlink target even when Git ignores it", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        canonical: {
          "/repo/secrets": "/repo/.env",
        },
        stats: {
          "/repo": { isDirectory: true },
          "/repo/.env": { isDirectory: false, isFile: true, size: 12, mediaRevision: "v1" },
        },
        files: {
          "/repo/.env": encoder.encode("SECRET=value"),
        },
      }),
      createFakeGitPort({ files: ["secrets"] }),
    );

    const input = readInput("secrets");
    await expect(Effect.runPromise(service.readTextFile(input))).resolves.toMatchObject({
      kind: "text",
      contents: "SECRET=value",
    });
    await expect(Effect.runPromise(service.prepareDownload(input))).resolves.toMatchObject({
      relativePath: "secrets",
      size: 12,
      revision: "v1",
    });
  });

  test("rejects previews and downloads when a symlink points outside the workspace", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        canonical: {
          "/repo/config-link": "/outside/config.txt",
        },
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({ files: ["config-link"] }),
    );

    const input = readInput("config-link");
    await expect(Effect.runPromise(service.readTextFile(input))).rejects.toThrow(
      "outside the selected workspace root",
    );
    await expect(Effect.runPromise(service.prepareDownload(input))).rejects.toThrow(
      "outside the selected workspace root",
    );
  });

  test("requires a Git repository when reading a workspace file", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
          "/repo/README.md": { isDirectory: false, isFile: true, size: 2, mtimeMs: 20 },
        },
      }),
      createFakeGitPort({ isRepository: false, files: ["README.md"] }),
    );

    const input = readInput("README.md");
    await expect(Effect.runPromise(service.readTextFile(input))).rejects.toThrow("Git checkout");
    await expect(Effect.runPromise(service.prepareDownload(input))).rejects.toThrow("Git checkout");
  });

  test("accepts contained files whose names begin with two dots", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
          "/repo/..config": { isDirectory: false, isFile: true, size: 2, mtimeMs: 20 },
        },
        files: { "/repo/..config": encoder.encode("ok") },
      }),
      createFakeGitPort({ files: ["..config"] }),
    );

    await expect(
      Effect.runPromise(service.readTextFile(readInput("..config"))),
    ).resolves.toMatchObject({ kind: "text", relativePath: "..config", contents: "ok" });
  });

  test("rejects canonical files that resolve to an absolute UNC path", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        canonical: {
          "/repo/link.txt": "\\\\server\\share\\secret.txt",
        },
        relative: () => "\\\\server\\share\\secret.txt",
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({ files: ["link.txt"] }),
    );

    await expect(Effect.runPromise(service.readTextFile(readInput("link.txt")))).rejects.toThrow(
      "outside the selected workspace root",
    );
  });

  test("uses the renamed destination path from git status", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["src/new.ts"],
        statuses: [
          {
            path: "src/new.ts",
            originalPath: "src/old.ts",
            status: "renamed",
            staged: true,
          },
        ],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toContainEqual({
      path: "src/new.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "renamed",
    });
    expect(tree.entries.some((entry) => entry.path === "src/old.ts")).toBe(false);
  });

  test("preserves literal backslashes in POSIX Git paths", async () => {
    const filePath = "a\\b.txt";
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: [filePath],
        statuses: [{ path: filePath, status: "modified", staged: false }],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toContainEqual({
      path: filePath,
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "modified",
    });
    expect(tree.entries).toHaveLength(1);
  });

  test("emits materialized directories as directory entries", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({ files: ["nested"], directories: ["nested"] }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toEqual([
      {
        path: "nested",
        kind: "directory",
        size: null,
        mtimeMs: null,
        gitStatus: null,
      },
    ]);
  });

  test("emits one directory when a tracked file is replaced by a directory", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({ stats: { "/repo": { isDirectory: true } } }),
      createFakeGitPort({
        files: ["foo", "foo/bar.ts"],
        statuses: [
          { path: "foo", status: "deleted", staged: false },
          { path: "foo/bar.ts", status: "untracked", staged: false },
        ],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries.filter((entry) => entry.path === "foo")).toEqual([
      {
        path: "foo",
        kind: "directory",
        size: null,
        mtimeMs: null,
        gitStatus: "deleted",
      },
    ]);
    expect(tree.entries).toContainEqual({
      path: "foo/bar.ts",
      kind: "file",
      size: null,
      mtimeMs: null,
      gitStatus: "untracked",
    });
  });

  test("emits a materialized file instead of its deleted descendants", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({ stats: { "/repo": { isDirectory: true } } }),
      createFakeGitPort({
        files: ["foo", "foo/bar.ts"],
        statuses: [
          { path: "foo", status: "untracked", staged: false },
          { path: "foo/bar.ts", status: "deleted", staged: false },
        ],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toEqual([
      {
        path: "foo",
        kind: "file",
        size: null,
        mtimeMs: null,
        gitStatus: "untracked",
      },
    ]);
  });

  test("emits a file when a tracked Git link becomes a regular file", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({ stats: { "/repo": { isDirectory: true } } }),
      createFakeGitPort({
        files: ["nested-checkout"],
        directories: ["nested-checkout"],
        statuses: [{ path: "nested-checkout", status: "typechange", staged: false }],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toEqual([
      {
        path: "nested-checkout",
        kind: "file",
        size: null,
        mtimeMs: null,
        gitStatus: "modified",
      },
    ]);
  });

  test("emits a directory when a tracked file becomes an embedded repository", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({ stats: { "/repo": { isDirectory: true } } }),
      createFakeGitPort({
        files: ["nested-checkout"],
        worktreeDirectories: ["nested-checkout"],
        statuses: [{ path: "nested-checkout", status: "typechange", staged: false }],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries).toEqual([
      {
        path: "nested-checkout",
        kind: "directory",
        size: null,
        mtimeMs: null,
        gitStatus: "modified",
      },
    ]);
  });

  test("adapts known Git-only statuses without a generic fallback", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["copied.ts", "conflicted.ts", "typechanged.ts"],
        statuses: [
          { path: "copied.ts", status: "copied", staged: true },
          { path: "conflicted.ts", status: "unmerged", staged: true },
          { path: "typechanged.ts", status: "typechange", staged: false },
        ],
      }),
    );

    const tree = await Effect.runPromise(service.listTree({ rootPath: "/repo" }));

    expect(tree.entries.find((entry) => entry.path === "copied.ts")?.gitStatus).toBe("added");
    expect(tree.entries.find((entry) => entry.path === "conflicted.ts")?.gitStatus).toBe(
      "modified",
    );
    expect(tree.entries.find((entry) => entry.path === "typechanged.ts")?.gitStatus).toBe(
      "modified",
    );
  });

  test("rejects unrecognized Git status values", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["src/index.ts"],
        statuses: [{ path: "src/index.ts", status: "unexpected", staged: false }],
      }),
    );

    await expect(Effect.runPromise(service.listTree({ rootPath: "/repo" }))).rejects.toThrow(
      "Unrecognized Git status value: unexpected",
    );
  });

  test("preserves the more specific status when target and worktree changes overlap", async () => {
    const service = createWorkspaceFilesService(
      createFakeFilesystem({
        stats: {
          "/repo": { isDirectory: true },
        },
      }),
      createFakeGitPort({
        files: ["src/new.ts"],
        changedFiles: [{ path: "src/new.ts", status: "renamed" }],
        statuses: [{ path: "src/new.ts", status: "modified", staged: false }],
      }),
    );

    const tree = await Effect.runPromise(
      service.listTree({ rootPath: "/repo", targetBranch: "origin/main" }),
    );

    expect(tree.entries.find((entry) => entry.path === "src/new.ts")?.gitStatus).toBe("renamed");
  });
});
