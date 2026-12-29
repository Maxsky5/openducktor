import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { posix } from "node:path";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { FilesystemDirectoryEntry, FilesystemPort } from "../../ports/filesystem-port";
import { createFilesystemService } from "./filesystem-service";

const listInput = (path: string, includeFiles = false) => ({
  runnerId: TEST_RUNNER_ID,
  path,
  includeFiles,
});

/** A read that fails with the native error `cause`. */
const failedRead = (cause: Error) =>
  Effect.fail(new HostOperationError({ operation: "test.effect", message: cause.message, cause }));
const createFakeFilesystem = ({
  home = "/home/dev",
  entries = {},
  stats = {},
  statErrors = {},
  existingPaths = new Set<string>(),
}: {
  home?: string | null;
  entries?: Record<string, FilesystemDirectoryEntry[]>;
  stats?: Record<string, boolean>;
  statErrors?: Record<string, Error>;
  existingPaths?: Set<string>;
}): FilesystemPort => ({
  extension: posix.extname,
  homeDirectory: () => home,
  canonicalize: (path) =>
    path.includes("missing")
      ? failedRead(Object.assign(new Error("not found"), { code: "ENOENT" }))
      : Effect.succeed(path),
  readDirectory: (path) => Effect.succeed(entries[path] ?? []),
  stat: (path) => {
    if (statErrors[path]) return failedRead(statErrors[path]);
    const isDirectory = stats[path];
    return isDirectory === undefined
      ? failedRead(new Error(`Missing stat fixture for ${path}`))
      : Effect.succeed({ isDirectory });
  },
  exists: (path) => Effect.succeed(existingPaths.has(path)),
  readFileBytes: () => Effect.succeed(new Uint8Array()),
  readFileSnapshot: () => Effect.die("not used"),
  replaceFileBytes: () => Effect.die("not used"),
  join: (...paths) => paths.join("/").replaceAll(/\/+/g, "/"),
  parent: (path) => {
    const parent = path.split("/").slice(0, -1).join("/");
    return parent.length > 0 ? parent : null;
  },
  relative: (from, to) => {
    if (to.startsWith(`${from}/`)) {
      return to.slice(from.length + 1);
    }
    return to;
  },
});
describe("createFilesystemService", () => {
  test("lists directories, marks git repos, and sorts entries", async () => {
    const filesystem = createFakeFilesystem({
      stats: {
        "/workspace": true,
        "/workspace/zeta": true,
        "/workspace/Alpha": true,
        "/workspace/notes.txt": false,
        "/workspace/repo-a": true,
      },
      entries: {
        "/workspace": [
          { name: "zeta", path: "/workspace/zeta" },
          { name: "notes.txt", path: "/workspace/notes.txt" },
          { name: "repo-a", path: "/workspace/repo-a" },
          { name: "Alpha", path: "/workspace/Alpha" },
        ],
      },
      existingPaths: new Set(["/workspace/repo-a/.git"]),
    });
    const listing = await Effect.runPromise(
      createFilesystemService(filesystem).listDirectory(listInput("/workspace")),
    );
    expect(listing.currentPath).toBe("/workspace");
    expect(listing.currentPathIsGitRepo).toBe(false);
    expect(listing.entries.map((entry) => [entry.name, entry.isGitRepo])).toEqual([
      ["Alpha", false],
      ["repo-a", true],
      ["zeta", false],
    ]);
  });
  test("includes files only when the caller requests them", async () => {
    const filesystem = createFakeFilesystem({
      stats: {
        "/workspace": true,
        "/workspace/bin": true,
        "/workspace/codex": false,
      },
      entries: {
        "/workspace": [
          { name: "codex", path: "/workspace/codex" },
          { name: "bin", path: "/workspace/bin" },
        ],
      },
    });

    const listing = await Effect.runPromise(
      createFilesystemService(filesystem).listDirectory(listInput("/workspace", true)),
    );

    expect(listing.entries).toEqual([
      { name: "bin", path: "/workspace/bin", isDirectory: true, isGitRepo: false },
      { name: "codex", path: "/workspace/codex", isDirectory: false, isGitRepo: false },
    ]);
  });
  test("omits directory entries whose targets disappeared before stat", async () => {
    const missingTargetError = Object.assign(new Error("no such file or directory"), {
      code: "ENOENT",
    });
    const filesystem = createFakeFilesystem({
      stats: {
        "/workspace": true,
        "/workspace/claude": false,
      },
      statErrors: { "/workspace/hermes": missingTargetError },
      entries: {
        "/workspace": [
          { name: "claude", path: "/workspace/claude" },
          { name: "hermes", path: "/workspace/hermes" },
        ],
      },
    });

    const listing = await Effect.runPromise(
      createFilesystemService(filesystem).listDirectory(listInput("/workspace", true)),
    );

    expect(listing.entries).toEqual([
      { name: "claude", path: "/workspace/claude", isDirectory: false, isGitRepo: false },
    ]);
  });
  test("keeps non-missing entry stat failures actionable", async () => {
    const accessError = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const filesystem = createFakeFilesystem({
      stats: { "/workspace": true },
      statErrors: { "/workspace/private": accessError },
      entries: {
        "/workspace": [{ name: "private", path: "/workspace/private" }],
      },
    });

    const error = await Effect.runPromise(
      Effect.flip(createFilesystemService(filesystem).listDirectory(listInput("/workspace", true))),
    );

    expect(error).toMatchObject({
      message: "Failed to read directory '/workspace': HostOperationError: permission denied",
    });
  });
  test("uses the home directory when path is omitted", async () => {
    const filesystem = createFakeFilesystem({
      stats: { "/home/dev": true },
      entries: { "/home/dev": [] },
    });
    const listing = await Effect.runPromise(createFilesystemService(filesystem).listDirectory());
    expect(listing.currentPath).toBe("/home/dev");
    expect(listing.homePath).toBe("/home/dev");
  });
  test("expands tilde paths before canonicalizing", async () => {
    const filesystem = createFakeFilesystem({
      stats: { "/home/dev/projects": true },
      entries: { "/home/dev/projects": [] },
    });
    const listing = await Effect.runPromise(
      createFilesystemService(filesystem).listDirectory(listInput('  "~/projects" ')),
    );
    expect(listing.currentPath).toBe("/home/dev/projects");
  });
  test("rejects empty path input", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        createFilesystemService(createFakeFilesystem({})).listDirectory(listInput("   ")),
      ),
    );
    expect(error).toMatchObject({
      message: "Path is empty; provide a valid path",
    });
  });
  test("returns a typed not-found error for missing directories", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        createFilesystemService(createFakeFilesystem({})).listDirectory(listInput("/missing")),
      ),
    );
    expect(error.message).toBe("Directory does not exist: /missing");
  });
});
