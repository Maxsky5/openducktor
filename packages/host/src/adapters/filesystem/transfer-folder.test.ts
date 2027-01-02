import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { pack } from "tar-stream";
import { createTransferFolder } from "./transfer-folder";

const folder = createTransferFolder();
const { signal } = new AbortController();
let root: string;
let source: string;
let target: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "odt-transfer-folder-"));
  source = join(root, "source");
  target = join(root, "target");
  await mkdir(source);
  await mkdir(target);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const copy = async () => {
  const chunks: Uint8Array[] = [];
  await folder.send(
    source,
    async (chunk) => {
      chunks.push(chunk);
    },
    signal,
  );
  await folder.receive(
    target,
    (async function* () {
      yield* chunks;
    })(),
    signal,
  );
};
const fingerprint = (directory: string) => Effect.runPromise(folder.fingerprint(directory));

describe("transfer folder", () => {
  test("copies hidden, ignored, nested, empty, and long entries with their metadata", async () => {
    await mkdir(join(source, ".git", "objects"), { recursive: true });
    await mkdir(join(source, "node_modules", "empty"), { recursive: true });
    await writeFile(join(source, ".git", "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(source, ".env"), "SECRET=1");
    await writeFile(join(source, "empty.txt"), "");
    await writeFile(join(source, `${"é".repeat(100)}.txt`), "long");
    await writeFile(join(source, "large.bin"), Buffer.alloc(3_000_000, 7));
    await writeFile(join(source, "run.sh"), "#!/bin/sh\n");
    await chmod(join(source, "run.sh"), 0o755);
    await symlink("../outside", join(source, "link"));
    await symlink("missing", join(source, "node_modules", "dangling"));
    await utimes(join(source, ".env"), 1_700_000_000.123, 1_700_000_000.123);
    await chmod(join(source, "node_modules", "empty"), 0o555);

    await copy();

    for (const name of [
      ".git",
      ".git/HEAD",
      ".env",
      "empty.txt",
      `${"é".repeat(100)}.txt`,
      "run.sh",
      "node_modules/empty",
      "node_modules/dangling",
    ]) {
      const [before, after] = await Promise.all([
        lstat(join(source, name)),
        lstat(join(target, name)),
      ]);
      expect([name, after.mode, Math.floor(after.mtimeMs)]).toEqual([
        name,
        before.mode,
        Math.floor(before.mtimeMs),
      ]);
    }
    expect((await readFile(join(target, "large.bin"))).length).toBe(3_000_000);
    expect(await readlink(join(target, "link"))).toBe("../outside");
    expect((await lstat(join(target, ".env"))).mtimeMs).toBe(1_700_000_000_123);
  });

  test("detects a changed file", async () => {
    await writeFile(join(source, "a.txt"), "one");
    const before = await fingerprint(source);
    await writeFile(join(source, "a.txt"), "three");
    expect(await fingerprint(source)).not.toBe(before);
  });

  test("fails for an entry that it cannot copy and names it", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(join(source, "agent.sock"), resolve));
    try {
      await expect(fingerprint(source)).rejects.toThrow("agent.sock");
      await expect(copy()).rejects.toThrow("agent.sock");
    } finally {
      server.close();
    }
  });

  test("names an unreadable file", async () => {
    await writeFile(join(source, "private.txt"), "x");
    await chmod(join(source, "private.txt"), 0);
    await expect(copy()).rejects.toThrow("private.txt");
  });

  const receiveArchive = (build: (archive: ReturnType<typeof pack>) => void) => {
    const archive = pack();
    build(archive);
    archive.finalize();
    return folder.receive(
      target,
      (async function* () {
        for await (const chunk of archive) if (chunk instanceof Uint8Array) yield chunk;
      })(),
      signal,
    );
  };

  test("refuses a path outside the folder", async () => {
    await expect(
      receiveArchive((archive) => archive.entry({ name: "../escape.txt" }, "x")),
    ).rejects.toThrow("leaves the folder");
  });

  test("never writes through a link", async () => {
    await expect(
      receiveArchive((archive) => {
        archive.entry({ name: "link", type: "symlink", linkname: root });
        archive.entry({ name: "link/escape.txt" }, "x");
      }),
    ).rejects.toThrow("link/escape.txt");
    expect(await lstat(join(root, "escape.txt")).catch(() => null)).toBeNull();
  });

  test("refuses two entries with one name", async () => {
    await expect(
      receiveArchive((archive) => {
        archive.entry({ name: "a.txt" }, "one");
        archive.entry({ name: "a.txt" }, "two");
      }),
    ).rejects.toThrow("same name");
  });
});
