import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { createFilesystemAdapter } from "./filesystem-adapter";

const tempDirectories: string[] = [];
const encoder = new TextEncoder();

const createTempFile = async (contents: Uint8Array): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), "openducktor-file-write-"));
  tempDirectories.push(directory);
  const filePath = path.join(directory, "file.txt");
  await writeFile(filePath, contents);
  return realpath(filePath);
};

/** The error of a replacement with other contents. It rejects when the replacement succeeds. */
const replaceError = (input: { path: string; root: string; revision: string; maxBytes?: number }) =>
  Effect.runPromise(
    Effect.flip(
      createFilesystemAdapter().replaceFileBytes({
        canonicalRootPath: input.root,
        path: input.path,
        expectedRevision: input.revision,
        bytes: encoder.encode("draft"),
        maxCurrentBytes: input.maxBytes ?? 1024,
      }),
    ),
  );

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("createFilesystemAdapter file snapshots", () => {
  for (const operation of ["read_snapshot", "replace"] as const) {
    test.skipIf(process.platform === "win32")(
      `rejects a FIFO without waiting for a writer: ${operation}`,
      async () => {
        const filePath = await createTempFile(encoder.encode("original"));
        const filesystem = createFilesystemAdapter();
        const original = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
        await rename(filePath, `${filePath}.original`);
        const mkfifo = Bun.spawnSync(["mkfifo", filePath]);
        expect(mkfifo.exitCode).toBe(0);
        // A blocked native open cannot be canceled in this process. Kill its child on timeout.
        const child = Bun.spawn(
          [
            process.execPath,
            "--eval",
            `
            import { Cause, Effect, Option } from "effect";
            import path from "node:path";
            import { createFilesystemAdapter } from ${JSON.stringify(new URL("./filesystem-adapter.ts", import.meta.url).href)};
            const [filePath, revision, operation] = process.argv.slice(1);
            const filesystem = createFilesystemAdapter();
            const exit = await Effect.runPromiseExit(operation === "read_snapshot"
              ? filesystem.readFileSnapshot(filePath, 1024)
              : filesystem.replaceFileBytes({ canonicalRootPath: path.dirname(filePath), path: filePath,
                  expectedRevision: revision, bytes: new TextEncoder().encode("draft"), maxCurrentBytes: 1024 }));
            console.log(JSON.stringify({ tag: exit._tag, failure: exit._tag === "Failure"
              ? Option.getOrNull(Cause.findErrorOption(exit.cause)) : null }));
          `,
            filePath,
            original.revision,
            operation,
          ],
          { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" },
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const exitCode = await Promise.race([
            child.exited,
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), 2_000);
            }),
          ]);
          expect(exitCode).toBe(0);
          const output = JSON.parse(await new Response(child.stdout).text());
          expect(output).toMatchObject({
            tag: "Failure",
            failure: { code: "unavailable_file", operation },
          });
          expect(await readFile(`${filePath}.original`, "utf8")).toBe("original");
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          if (child.exitCode === null) child.kill("SIGKILL");
          await child.exited;
        }
      },
    );
  }

  test("replaces exact bytes on the existing file and preserves its mode", async () => {
    const filePath = await createTempFile(encoder.encode("longer original"));
    await chmod(filePath, 0o640);
    const filesystem = createFilesystemAdapter();
    const original = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
    const originalMetadata = await stat(filePath);

    const saved = await Effect.runPromise(
      filesystem.replaceFileBytes({
        canonicalRootPath: path.dirname(filePath),
        path: filePath,
        expectedRevision: original.revision,
        bytes: encoder.encode("short"),
        maxCurrentBytes: 1024,
      }),
    );

    expect(await readFile(filePath, "utf8")).toBe("short");
    expect(saved.bytes).toEqual(encoder.encode("short"));
    expect(saved.revision).not.toBe(original.revision);
    const savedMetadata = await stat(filePath);
    if (process.platform !== "win32") {
      expect(savedMetadata.mode & 0o777).toBe(0o640);
    }
    expect(savedMetadata.ino).toBe(originalMetadata.ino);
  });

  test("supports empty and longer replacements", async () => {
    const filePath = await createTempFile(encoder.encode("a"));
    const filesystem = createFilesystemAdapter();
    const first = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
    const empty = await Effect.runPromise(
      filesystem.replaceFileBytes({
        canonicalRootPath: path.dirname(filePath),
        path: filePath,
        expectedRevision: first.revision,
        bytes: new Uint8Array(),
        maxCurrentBytes: 1024,
      }),
    );
    await Effect.runPromise(
      filesystem.replaceFileBytes({
        canonicalRootPath: path.dirname(filePath),
        path: filePath,
        expectedRevision: empty.revision,
        bytes: encoder.encode("a longer replacement"),
        maxCurrentBytes: 1024,
      }),
    );
    expect(await readFile(filePath, "utf8")).toBe("a longer replacement");
  });

  test("rejects a stale revision without changing the file", async () => {
    const filePath = await createTempFile(encoder.encode("current"));

    const error = await replaceError({
      path: filePath,
      root: path.dirname(filePath),
      revision: "sha256:stale",
    });

    expect(error).toMatchObject({ code: "stale_revision" });
    expect(await readFile(filePath, "utf8")).toBe("current");
  });

  test("rejects a same-content file replacement", async () => {
    const filePath = await createTempFile(encoder.encode("same contents"));
    const movedPath = `${filePath}.original`;
    const filesystem = createFilesystemAdapter();
    const original = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
    await rename(filePath, movedPath);
    await writeFile(filePath, "same contents");

    const error = await replaceError({
      path: filePath,
      root: path.dirname(filePath),
      revision: original.revision,
    });

    expect(error).toMatchObject({ code: "stale_revision" });
    expect(await readFile(filePath, "utf8")).toBe("same contents");
    expect(await readFile(movedPath, "utf8")).toBe("same contents");
  });

  test("rejects a same-content symbolic-link swap without changing either target", async () => {
    const filePath = await createTempFile(encoder.encode("same contents"));
    const movedPath = `${filePath}.original`;
    const outsidePath = `${filePath}.outside`;
    const filesystem = createFilesystemAdapter();
    const original = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
    await writeFile(outsidePath, "same contents");
    await rename(filePath, movedPath);
    await symlink(outsidePath, filePath);

    const error = await replaceError({
      path: filePath,
      root: path.dirname(filePath),
      revision: original.revision,
    });

    expect(error).toMatchObject({ code: "unavailable_file" });
    expect(await readFile(outsidePath, "utf8")).toBe("same contents");
    expect(await readFile(movedPath, "utf8")).toBe("same contents");
  });

  test("rejects an in-root move that leaves a symbolic link at the original path", async () => {
    const filePath = await createTempFile(encoder.encode("same contents"));
    const movedPath = `${filePath}.moved`;
    const filesystem = createFilesystemAdapter();
    const original = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
    await rename(filePath, movedPath);
    await symlink(movedPath, filePath);

    const error = await replaceError({
      path: filePath,
      root: path.dirname(filePath),
      revision: original.revision,
    });

    expect(error).toMatchObject({ code: "unavailable_file" });
    expect(await readFile(movedPath, "utf8")).toBe("same contents");
  });

  test("rejects an in-root parent move that leaves a symbolic link at the original path", async () => {
    const rootDirectory = await mkdtemp(path.join(tmpdir(), "openducktor-file-write-root-"));
    tempDirectories.push(rootDirectory);
    const rootPath = await realpath(rootDirectory);
    const parentPath = path.join(rootPath, "nested");
    const movedParentPath = path.join(rootPath, "moved-nested");
    const filePath = path.join(parentPath, "file.txt");
    await mkdir(parentPath);
    await writeFile(filePath, "same contents");
    const filesystem = createFilesystemAdapter();
    const original = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
    await rename(parentPath, movedParentPath);
    await symlink(movedParentPath, parentPath);

    const error = await replaceError({
      path: filePath,
      root: rootPath,
      revision: original.revision,
    });

    expect(error).toMatchObject({ code: "unavailable_file" });
    expect(await readFile(path.join(movedParentPath, "file.txt"), "utf8")).toBe("same contents");
  });

  test("rejects a parent-directory pivot to the original file outside the workspace", async () => {
    const rootDirectory = await mkdtemp(path.join(tmpdir(), "openducktor-file-write-root-"));
    const outsideDirectory = await mkdtemp(path.join(tmpdir(), "openducktor-file-write-outside-"));
    tempDirectories.push(rootDirectory, outsideDirectory);
    const rootPath = await realpath(rootDirectory);
    const outsideRoot = await realpath(outsideDirectory);
    const parentPath = path.join(rootPath, "nested");
    const movedParentPath = path.join(outsideRoot, "nested");
    const filePath = path.join(parentPath, "file.txt");
    await mkdir(parentPath);
    await writeFile(filePath, "same contents");
    const filesystem = createFilesystemAdapter();
    const original = await Effect.runPromise(filesystem.readFileSnapshot(filePath, 1024));
    await rename(parentPath, movedParentPath);
    await symlink(movedParentPath, parentPath);

    const error = await replaceError({
      path: filePath,
      root: rootPath,
      revision: original.revision,
    });

    expect(error).toMatchObject({ code: "unavailable_file" });
    expect(await readFile(path.join(movedParentPath, "file.txt"), "utf8")).toBe("same contents");
  });

  test("rejects an oversized current file without changing it", async () => {
    const bytes = new Uint8Array(17).fill(0x61);
    const filePath = await createTempFile(bytes);

    const error = await replaceError({
      path: filePath,
      root: path.dirname(filePath),
      revision: "not-used",
      maxBytes: 16,
    });

    expect(error).toMatchObject({ code: "too_large" });
    expect(new Uint8Array(await readFile(filePath))).toEqual(bytes);
  });

  test("reports a missing target as unavailable", async () => {
    const tempDirectory = await mkdtemp(path.join(tmpdir(), "openducktor-file-write-"));
    tempDirectories.push(tempDirectory);
    const directory = await realpath(tempDirectory);

    const error = await replaceError({
      path: path.join(directory, "missing.txt"),
      root: directory,
      revision: "revision",
    });

    expect(error).toMatchObject({ code: "unavailable_file" });
  });

  test("reports a directory target as unavailable", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "openducktor-file-write-"));
    tempDirectories.push(directory);
    const filesystem = createFilesystemAdapter();

    const error = await Effect.runPromise(
      Effect.flip(filesystem.readFileSnapshot(directory, 1024)),
    );

    expect(error).toMatchObject({ code: "unavailable_file" });
  });
});
