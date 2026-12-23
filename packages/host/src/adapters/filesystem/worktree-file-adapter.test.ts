import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createWorktreeFileAdapter } from "./worktree-file-adapter";

const createTempRoot = (): Promise<string> => mkdtemp(path.join(tmpdir(), "odt-worktree-file-"));
describe("createWorktreeFileAdapter", () => {
  test.skipIf(process.platform !== "win32")(
    "removes a directory after the process that works in it stops",
    async () => {
      const root = await createTempRoot();
      const worktree = path.join(root, "worktree");
      await mkdir(worktree);
      // Windows keeps the working directory of a live process.
      const holder = Bun.spawn(
        [process.execPath, "-e", "console.log('ready'); setInterval(() => {}, 1000);"],
        { cwd: worktree, stdout: "pipe", stderr: "ignore" },
      );
      try {
        await holder.stdout.getReader().read();
        const firstAttempt = await rm(worktree, { force: true, recursive: true }).then(
          () => "removed",
          () => "held",
        );
        expect(firstAttempt).toBe("held");

        const removal = Effect.runPromise(
          createWorktreeFileAdapter().removePathIfPresent(worktree),
        );
        holder.kill();
        await removal;

        expect(await lstat(worktree).catch(() => null)).toBeNull();
      } finally {
        holder.kill();
        await holder.exited;
        await removeTestDirectory(root);
      }
    },
  );
  test("copies configured repository paths into a worktree", async () => {
    const root = await createTempRoot();
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "worktree");
    await mkdir(path.join(repo, "config"), { recursive: true });
    await mkdir(worktree, { recursive: true });
    await writeFile(path.join(repo, ".env"), "TOKEN=dev\n");
    await writeFile(path.join(repo, "config", "local.json"), "{}\n");
    const files = createWorktreeFileAdapter();
    try {
      await Effect.runPromise(
        files.copyConfiguredPaths(repo, worktree, [".env", "config/local.json"]),
      );
      await expect(readFile(path.join(worktree, ".env"), "utf8")).resolves.toBe("TOKEN=dev\n");
      await expect(readFile(path.join(worktree, "config", "local.json"), "utf8")).resolves.toBe(
        "{}\n",
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test.each([
    ["../secret", "Use a path inside the repository"],
    [" .env", "Use a path without spaces at its ends"],
  ])("rejects the configured copy path %p with the shared file rule", async (copyPath, message) => {
    const root = await createTempRoot();
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "worktree");
    await mkdir(repo, { recursive: true });
    await mkdir(worktree, { recursive: true });
    await writeFile(path.join(repo, "README.md"), "# repo\n");
    await writeFile(path.join(worktree, ".keep"), "");
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.copyConfiguredPaths(repo, worktree, [copyPath])),
      ).rejects.toThrow(message);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test.each([
    ["a nested Git checkout in a copied folder", "vendor/lib/.git/config", "vendor"],
    ["a link to Git metadata", null, "linked"],
  ])("rejects %s and copies nothing", async (_name, metadataFile, configured) => {
    const root = await realpath(await createTempRoot());
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "worktree");
    await mkdir(path.join(repo, "vendor/lib/.git"), { recursive: true });
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(worktree, { recursive: true });
    if (metadataFile) await writeFile(path.join(repo, metadataFile), "[core]\n");
    await writeFile(path.join(repo, ".git", "config"), "[core]\n");
    await symlink(".git/config", path.join(repo, "linked"));
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.copyConfiguredPaths(repo, worktree, [configured])),
      ).rejects.toThrow("cannot include Git metadata");
      await expect(readFile(path.join(worktree, configured, "lib/.git/config"))).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  const withCopyRoots = async (run: (repo: string, worktree: string) => Promise<void>) => {
    const root = await realpath(await createTempRoot());
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "worktree");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(repo, "config"), { recursive: true });
    await mkdir(worktree, { recursive: true });
    await writeFile(path.join(repo, ".git", "config"), "[core]\n");
    try {
      await run(repo, worktree);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  };
  test("rejects a file that a linked folder places in Git metadata", () =>
    withCopyRoots(async (repo, worktree) => {
      await symlink(".git", path.join(repo, "meta"));
      await expect(
        Effect.runPromise(
          createWorktreeFileAdapter().copyConfiguredPaths(repo, worktree, ["meta/config"]),
        ),
      ).rejects.toThrow("cannot include Git metadata");
      await expect(readFile(path.join(worktree, "meta/config"))).rejects.toThrow();
    }));
  test("keeps the text of a relative link in a copied folder", () =>
    withCopyRoots(async (repo, worktree) => {
      await writeFile(path.join(repo, "config", "local.json"), "{}\n");
      await symlink("local.json", path.join(repo, "config", "current.json"));
      await Effect.runPromise(
        createWorktreeFileAdapter().copyConfiguredPaths(repo, worktree, ["config"]),
      );
      await expect(readlink(path.join(worktree, "config", "current.json"))).resolves.toBe(
        "local.json",
      );
      await expect(readFile(path.join(worktree, "config", "current.json"), "utf8")).resolves.toBe(
        "{}\n",
      );
    }));
  test("removes a copied link whose target is not in the worktree, and fails", () =>
    withCopyRoots(async (repo, worktree) => {
      await writeFile(path.join(repo, "secret.env"), "TOKEN=1\n");
      await symlink("../secret.env", path.join(repo, "config", "env"));
      await expect(
        Effect.runPromise(
          createWorktreeFileAdapter().copyConfiguredPaths(repo, worktree, ["config"]),
        ),
      ).rejects.toThrow("link to a missing file: config/env");
      await expect(lstat(path.join(worktree, "config", "env"))).rejects.toThrow();
    }));
  test("resolves a missing cleanup path through a symlinked managed root", async () => {
    const root = await createTempRoot();
    const configuredRoot = path.join(root, "configured-worktrees");
    const managedRoot = path.join(root, "managed-worktrees");
    const missingWorktree = path.join(managedRoot, "task-1");
    await mkdir(managedRoot, { recursive: true });
    await symlink(managedRoot, configuredRoot);
    const canonicalManagedRoot = await realpath(managedRoot);
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(configuredRoot, missingWorktree)),
      ).resolves.toEqual({
        canonicalPath: path.join(canonicalManagedRoot, "task-1"),
        cleanupPath: path.join(canonicalManagedRoot, "task-1"),
        isSymlink: false,
        kind: "descendant",
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test("classifies a missing cleanup path whose symlinked parent leaves the managed root", async () => {
    const root = await createTempRoot();
    const managedRoot = path.join(root, "managed-worktrees");
    const outsideRoot = path.join(root, "outside");
    const symlinkedParent = path.join(managedRoot, "runtime-link");
    const missingWorktree = path.join(symlinkedParent, "task-1");
    await mkdir(managedRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    await symlink(outsideRoot, symlinkedParent);
    const canonicalOutsideRoot = await realpath(outsideRoot);
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, missingWorktree)),
      ).resolves.toEqual({
        canonicalPath: path.join(canonicalOutsideRoot, "task-1"),
        cleanupPath: path.join(canonicalOutsideRoot, "task-1"),
        isSymlink: true,
        kind: "outside",
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test("classifies an existing cleanup path whose symlinked parent leaves the managed root", async () => {
    const root = await createTempRoot();
    const managedRoot = path.join(root, "managed-worktrees");
    const outsideRoot = path.join(root, "outside");
    const symlinkedParent = path.join(managedRoot, "runtime-link");
    const outsideWorktree = path.join(outsideRoot, "task-1");
    const aliasedWorktree = path.join(symlinkedParent, "task-1");
    await mkdir(managedRoot, { recursive: true });
    await mkdir(outsideWorktree, { recursive: true });
    await symlink(outsideRoot, symlinkedParent);
    const canonicalOutsideWorktree = await realpath(outsideWorktree);
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, aliasedWorktree)),
      ).resolves.toEqual({
        canonicalPath: canonicalOutsideWorktree,
        cleanupPath: canonicalOutsideWorktree,
        isSymlink: true,
        kind: "outside",
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test("does not treat an outside creation path with a symlinked ancestor as a managed alias", async () => {
    const root = await createTempRoot();
    const managedRoot = path.join(root, "managed-worktrees");
    const outsideRoot = path.join(root, "outside");
    const outsideAlias = path.join(root, "outside-alias");
    const outsideWorktree = path.join(outsideRoot, "task-1");
    const aliasedWorktree = path.join(outsideAlias, "task-1");
    await mkdir(managedRoot, { recursive: true });
    await mkdir(outsideWorktree, { recursive: true });
    await symlink(outsideRoot, outsideAlias);
    const canonicalOutsideWorktree = await realpath(outsideWorktree);
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, aliasedWorktree)),
      ).resolves.toEqual({
        canonicalPath: canonicalOutsideWorktree,
        cleanupPath: canonicalOutsideWorktree,
        isSymlink: false,
        kind: "outside",
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test("classifies existing paths by their canonical containment", async () => {
    const root = await createTempRoot();
    const managedRoot = path.join(root, "managed-worktrees");
    const managedWorktree = path.join(managedRoot, "task-1");
    const outsideWorktree = path.join(root, "outside", "task-2");
    await mkdir(managedWorktree, { recursive: true });
    await mkdir(outsideWorktree, { recursive: true });
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, managedWorktree)),
      ).resolves.toMatchObject({ kind: "descendant" });
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, outsideWorktree)),
      ).resolves.toMatchObject({ kind: "outside" });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test("keeps a final managed symlink as the filesystem cleanup entry", async () => {
    const root = await createTempRoot();
    const managedRoot = path.join(root, "managed-worktrees");
    const targetPath = path.join(managedRoot, "task-target");
    const symlinkPath = path.join(managedRoot, "task-link");
    await mkdir(targetPath, { recursive: true });
    await symlink(targetPath, symlinkPath);
    const canonicalTargetPath = await realpath(targetPath);
    const canonicalManagedRoot = await realpath(managedRoot);
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, symlinkPath)),
      ).resolves.toEqual({
        canonicalPath: canonicalTargetPath,
        cleanupPath: path.join(canonicalManagedRoot, "task-link"),
        isSymlink: true,
        kind: "descendant",
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test("classifies an outside symlink entry as outside even when its target is managed", async () => {
    const root = await createTempRoot();
    const managedRoot = path.join(root, "managed-worktrees");
    const targetPath = path.join(managedRoot, "task-target");
    const outsideRoot = path.join(root, "outside");
    const symlinkPath = path.join(outsideRoot, "task-link");
    await mkdir(targetPath, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    await symlink(targetPath, symlinkPath);
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, symlinkPath)),
      ).resolves.toMatchObject({ isSymlink: true, kind: "outside" });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  test("does not classify the managed root itself as a cleanup target", async () => {
    const root = await createTempRoot();
    const managedRoot = path.join(root, "managed-worktrees");
    await mkdir(managedRoot, { recursive: true });
    const canonicalManagedRoot = await realpath(managedRoot);
    const files = createWorktreeFileAdapter();
    try {
      await expect(
        Effect.runPromise(files.resolvePathWithinRoot(managedRoot, managedRoot)),
      ).resolves.toEqual({
        canonicalPath: canonicalManagedRoot,
        cleanupPath: canonicalManagedRoot,
        isSymlink: false,
        kind: "outside",
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
