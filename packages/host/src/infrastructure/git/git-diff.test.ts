import { describe, expect, test } from "bun:test";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileStatus, GitFileDiff } from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import fixtures from "./fixtures/no-index-diffs.json";
import { createDefaultGitRunner, type GitCommandRunner } from "./git-command-runner";
import { buildFileDiffs } from "./git-diff";

const status = (file: string): FileStatus => ({ path: file, status: "untracked", staged: false });
const withFiles = async (files: string[], run: (root: string) => Promise<void>) => {
  const root = await mkdtemp(path.join(tmpdir(), "odt-untracked-"));
  try {
    for (const file of files) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), "hello\n");
    }
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

describe("untracked file diffs", () => {
  for (const fixture of fixtures) {
    test(`parses the Git fixture for ${JSON.stringify(fixture.file)}`, async () => {
      // The runner owns filename transport, so these fixtures also run on Windows.
      const runner: GitCommandRunner = () =>
        Effect.succeed({
          ok: false,
          exitCode: 1,
          stdout: fixture.combined,
          stderr: "",
        });
      await withFiles(["placeholder"], async (root) => {
        await expect(
          Effect.runPromise(buildFileDiffs(runner, root, [status(fixture.file)], "", "")),
        ).resolves.toEqual([
          {
            file: fixture.file,
            type: "added",
            additions: fixture.additions,
            deletions: 0,
            diff: fixture.patch.replace(/\r?\n/g, "\n") + "\n",
          },
        ]);
      });
    });
  }

  for (const count of [0, 1, 4]) {
    test(`uses ${count} commands with bounded concurrency and stable results`, async () => {
      const files = Array.from({ length: count }, (_, index) => `file-${index}.txt`);
      await withFiles(files, async (root) => {
        let calls = 0;
        let active = 0;
        let peak = 0;
        const program = Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const runner: GitCommandRunner = (_root, args) =>
            Effect.gen(function* () {
              expect(args.slice(0, 8)).toEqual([
                "diff",
                "--no-index",
                "--numstat",
                "-z",
                "--patch",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--",
              ]);
              const file = args.at(-1)!;
              calls += 1;
              active += 1;
              peak = Math.max(peak, active);
              if (active === Math.min(count, 4)) yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              active -= 1;
              return {
                ok: false,
                exitCode: 1,
                stdout: `1\t0\t\0/dev/null\0${file}\0\0diff --git a/${file} b/${file}\nnew file mode 100644\n`,
                stderr: "",
              };
            });
          const fiber = yield* Effect.forkChild(
            buildFileDiffs(
              runner,
              root,
              files.flatMap((file) => [status(file), status(file)]),
              "",
              "",
            ),
          );
          if (count > 0) yield* Deferred.await(started);
          yield* Deferred.succeed(release, undefined);
          return yield* Fiber.join(fiber);
        });
        const result = await Effect.runPromise(program);
        expect(calls).toBe(count);
        expect(peak).toBe(Math.min(count, 4));
        expect(result).toEqual(
          files
            .sort((a, b) => a.localeCompare(b))
            .map((file) => ({
              file,
              type: "added",
              additions: 1,
              deletions: 0,
              diff: `diff --git a/${file} b/${file}\nnew file mode 100644\n\n`,
            })),
        );
      });
    });
  }

  test("rejects a failed command even when stdout contains a valid diff", async () => {
    const fixture = fixtures[0]!;
    const runner: GitCommandRunner = () =>
      Effect.succeed({ ok: false, exitCode: 2, stdout: fixture.combined, stderr: "read failed" });
    await withFiles([fixture.file], async (root) => {
      await expect(
        Effect.runPromise(buildFileDiffs(runner, root, [status(fixture.file)], "", "")),
      ).rejects.toThrow("read failed");
    });
  });
});

test("expands each directory once and deduplicates paths before loading diffs", async () => {
  await withFiles(["generated/file.txt"], async (root) => {
    const file = "generated/ spaced\t\nfile.txt ";
    const calls: string[][] = [];
    const runner: GitCommandRunner = (_root, args) => {
      calls.push(args);
      if (args[0] === "ls-files")
        return Effect.succeed({ ok: true, stdout: `${file}\0${file}\0tracked.txt\0`, stderr: "" });
      return Effect.succeed({
        ok: false,
        exitCode: 1,
        stdout: `1\t0\t\0/dev/null\0${file}\0\0diff --git a/file b/file\nnew file mode 100644\n`,
        stderr: "",
      });
    };
    const result = await Effect.runPromise(
      buildFileDiffs(
        runner,
        root,
        [status("generated/"), status("generated/"), status(file)],
        "2\t1\ttracked.txt\0",
        "diff --git a/tracked.txt b/tracked.txt\n",
      ),
    );
    expect(calls).toEqual([
      ["ls-files", "--others", "--exclude-standard", "-z", "--", "generated/"],
      [
        "diff",
        "--no-index",
        "--numstat",
        "-z",
        "--patch",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--",
        "/dev/null",
        file,
      ],
    ]);
    expect(result).toEqual([
      {
        file,
        type: "added",
        additions: 1,
        deletions: 0,
        diff: "diff --git a/file b/file\nnew file mode 100644\n\n",
      },
      {
        file: "tracked.txt",
        type: "modified",
        additions: 2,
        deletions: 1,
        diff: "diff --git a/tracked.txt b/tracked.txt\n\n",
      },
    ]);
  });
});

test("reads tracked paths that Git quotes or that hold spaces", async () => {
  const runner: GitCommandRunner = () => Effect.die(new Error("Tracked diffs run no command."));
  const patch = [
    'diff --git "a/\\303\\251.txt" "b/\\303\\251.txt"',
    "index 111..222 100644",
    '--- "a/\\303\\251.txt"',
    '+++ "b/\\303\\251.txt"',
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "diff --git a/new file.txt b/new file.txt",
    "index 333..444 100644",
    "--- a/new file.txt\t",
    "+++ b/new file.txt\t",
    "@@ -1 +1,2 @@",
    " old",
    "+new",
    "diff --git a/old name.txt b/new name.txt",
    "similarity index 100%",
    "rename from old name.txt",
    "rename to new name.txt",
    'diff --git a/plain.txt "b/tab\\tname.txt"',
    "similarity index 100%",
    "rename from plain.txt",
    'rename to "tab\\tname.txt"',
    "",
  ].join("\n");
  // -z writes paths without quotes. A rename record holds both paths.
  const numstat = [
    "1\t1\t\u00e9.txt",
    "1\t0\tnew file.txt",
    "0\t0\t",
    "old name.txt",
    "new name.txt",
    "0\t0\t",
    "plain.txt",
    "tab\tname.txt",
    "",
  ].join("\0");

  const result = await Effect.runPromise(buildFileDiffs(runner, "/repo", [], numstat, patch));

  expect(
    result.map(({ file, type, additions, deletions }) => [file, type, additions, deletions]),
  ).toEqual([
    ["\u00e9.txt", "modified", 1, 1],
    ["new file.txt", "modified", 1, 0],
    ["new name.txt", "renamed", 0, 0],
    ["tab\tname.txt", "renamed", 0, 0],
  ]);
  expect(result[0]?.diff).toContain("+new");
});

test("reads a copy as a new file, because a write reads it alone", async () => {
  const runner: GitCommandRunner = () => Effect.die(new Error("Tracked diffs run no command."));
  const patch = [
    "diff --git a/old.txt b/new.txt",
    "similarity index 95%",
    "copy from old.txt",
    "copy to new.txt",
    "index 111..222 100644",
    "--- a/old.txt",
    "+++ b/new.txt",
    "@@ -1 +1,2 @@",
    " old",
    "+copy edit",
    "",
  ].join("\n");

  const result = await Effect.runPromise(
    buildFileDiffs(runner, "/repo", [], "1\t0\t\0old.txt\0new.txt\0", patch),
  );

  expect(result.map(({ file, type }) => [file, type])).toEqual([["new.txt", "added"]]);
});

test("reads edits that stay inside a submodule as a submodule change", async () => {
  const runner: GitCommandRunner = () => Effect.die(new Error("Tracked diffs run no command."));
  const oid = "0332".padEnd(40, "0");
  const patch = [
    "diff --git a/sub b/sub",
    "--- a/sub",
    "+++ b/sub",
    "@@ -1 +1 @@",
    `-Subproject commit ${oid}`,
    `+Subproject commit ${oid}-dirty`,
    "",
  ].join("\n");

  const result = await Effect.runPromise(buildFileDiffs(runner, "/repo", [], "0\t0\tsub\0", patch));

  expect(result.map(({ file, type }) => [file, type])).toEqual([["sub", "submodule"]]);
});

test("reads a file whose text names a submodule commit as a file", async () => {
  const runner: GitCommandRunner = () => Effect.die(new Error("Tracked diffs run no command."));
  const oid = "0332".padEnd(40, "0");
  const patch = [
    "diff --git a/note.txt b/note.txt",
    `index ${"1".repeat(40)}..${"2".repeat(40)} 100644`,
    "--- a/note.txt",
    "+++ b/note.txt",
    "@@ -1 +1 @@",
    `-Subproject commit ${oid}`,
    `+Subproject commit ${oid}-dirty`,
    "",
  ].join("\n");

  const result = await Effect.runPromise(
    buildFileDiffs(runner, "/repo", [], "1\t1\tnote.txt\0", patch),
  );

  expect(result.map(({ file, type }) => [file, type])).toEqual([["note.txt", "modified"]]);
});

for (const [stdout, ok, message] of [
  ["", true, "returned no files"],
  ["partial\0", false, "cannot list directory"],
] as const) {
  test(`reports directory expansion failure: ${message}`, async () => {
    await withFiles(["dir/file"], async (root) => {
      const runner: GitCommandRunner = () =>
        Effect.succeed({ ok, stdout, stderr: ok ? "" : message });
      await expect(
        Effect.runPromise(buildFileDiffs(runner, root, [status("dir/")], "", "")),
      ).rejects.toThrow(message);
    });
  });
}

for (const exitCode of [0, 1]) {
  test(`accepts valid combined output at exit ${exitCode}`, async () => {
    const fixture = fixtures[0]!;
    const runner: GitCommandRunner = () =>
      Effect.succeed({ ok: exitCode === 0, exitCode, stdout: fixture.combined, stderr: "" });
    await withFiles([fixture.file], async (root) => {
      const result = await Effect.runPromise(
        buildFileDiffs(runner, root, [status(fixture.file)], "", ""),
      );
      expect(result[0]?.additions).toBe(1);
    });
  });
}

for (const stdout of [
  "",
  "not numstat",
  fixtures[0]!.combined.replace("plain.txt\0", "other.txt\0"),
  "1\t0\t\0/dev/null\0plain.txt\0",
  "1\t0\t\0/dev/null\0plain.txt\0\0not a patch",
]) {
  test(`rejects missing or malformed combined output ${JSON.stringify(stdout.slice(0, 30))}`, async () => {
    const runner: GitCommandRunner = () =>
      Effect.succeed({ ok: false, exitCode: 1, stdout, stderr: "cannot read file" });
    await withFiles(["plain.txt"], async (root) => {
      await expect(
        Effect.runPromise(buildFileDiffs(runner, root, [status("plain.txt")], "", "")),
      ).rejects.toThrow("no matching diff entry for plain.txt");
    });
  });
}

test("stops queued work and finalizes active workers after a command failure", async () => {
  await withFiles(
    Array.from({ length: 8 }, (_, i) => `${i}.txt`),
    async (root) => {
      let calls = 0;
      let active = 0;
      const program = Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const runner: GitCommandRunner = (_root, args) => {
          if (args[0] === "rev-parse")
            return Effect.succeed({ ok: true, stdout: "sha1\n", stderr: "" });
          // The batch cannot read the files, so each file is read alone.
          if (!args.includes("--no-index"))
            return Effect.succeed({ ok: false, exitCode: 128, stdout: "", stderr: "batch failed" });
          return Effect.gen(function* () {
            calls += 1;
            active += 1;
            if (calls === 4) yield* Deferred.succeed(started, undefined);
            if (args.at(-1) === "0.txt") {
              yield* Deferred.await(started);
              return { ok: false, exitCode: 2, stdout: "partial", stderr: "disk read failed" };
            }
            return yield* Effect.never;
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                active -= 1;
              }),
            ),
          );
        };
        return yield* buildFileDiffs(
          runner,
          root,
          Array.from({ length: 8 }, (_, i) => status(`${i}.txt`)),
          "",
          "",
        );
      });
      await expect(Effect.runPromise(program)).rejects.toThrow("disk read failed");
      expect(calls).toBe(4);
      expect(active).toBe(0);
    },
  );
});

test("matches the recorded patches with real Git, including directory expansion", async () => {
  const supported = fixtures.filter(
    // oxlint-disable-next-line no-control-regex -- Windows forbids control characters in filenames.
    (fixture) => process.platform !== "win32" || !/[<>:"\\|?*\x00-\x1f]|[ .]$/.test(fixture.file),
  );
  await withFiles(
    supported.map((fixture) => fixture.file),
    async (root) => {
      const runner = createDefaultGitRunner(() => process.env, { command: "git" });
      await Effect.runPromise(runner(root, ["init", "--quiet"]));
      await Effect.runPromise(runner(root, ["config", "core.autocrlf", "false"]));
      for (const fixture of supported)
        await writeFile(path.join(root, fixture.file), fixture.content);
      const expected = supported
        .map((fixture): GitFileDiff => ({
          file: fixture.file,
          type: "added",
          additions: fixture.additions,
          deletions: 0,
          diff: fixture.patch.replace(/\r?\n/g, "\n") + "\n",
        }))
        .sort((a, b) => a.file.localeCompare(b.file));
      for (const statuses of [[status(".")], supported.map((fixture) => status(fixture.file))]) {
        const result = await Effect.runPromise(buildFileDiffs(runner, root, statuses, "", ""));
        expect(result).toEqual(expected);
      }
      await expect(
        Effect.runPromise(buildFileDiffs(runner, root, [status("missing.txt")], "", "")),
      ).rejects.toThrow("missing.txt");
    },
  );
});

describe("batched untracked file diffs", () => {
  const gitRunner = createDefaultGitRunner(() => process.env, { command: "git" });
  const git = (root: string, ...args: string[]) => Effect.runPromise(gitRunner(root, args));
  /** Records each command and the temporary index of each batch. `before` runs ahead of a command. */
  const recordingRunner = (before: (args: string[]) => Promise<void> = async () => {}) => {
    const commands: string[] = [];
    const indexFiles: string[] = [];
    const runner: GitCommandRunner = (directory, args, options) => {
      const indexFile = options?.env?.["GIT_INDEX_FILE"];
      if (indexFile) indexFiles.push(indexFile);
      commands.push(args.includes("--no-index") ? "single" : indexFile ? "batch" : args[0]!);
      return Effect.promise(() => before(args)).pipe(
        Effect.andThen(gitRunner(directory, args, options)),
      );
    };
    return { runner, commands, indexFiles };
  };
  const withRepository = (
    contents: Record<string, string | Buffer>,
    run: (root: string, files: string[]) => Promise<void>,
    initArgs: string[] = [],
  ) =>
    withFiles([], async (root) => {
      await git(root, "init", "--quiet", ...initArgs);
      await git(root, "config", "core.autocrlf", "false");
      for (const [file, content] of Object.entries(contents)) {
        await mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await writeFile(path.join(root, file), content);
      }
      await run(root, Object.keys(contents));
    });
  const read = (runner: GitCommandRunner, root: string, files: string[], fullIndex = true) =>
    Effect.runPromise(buildFileDiffs(runner, root, files.map(status), "", "", { fullIndex }));
  /** One file alone never uses the batch, so these reads give the expected output. */
  const readEachAlone = async (root: string, files: string[], fullIndex = true) => {
    const diffs: GitFileDiff[] = [];
    for (const file of files) diffs.push(...(await read(gitRunner, root, [file], fullIndex)));
    return diffs.sort((left, right) => left.file.localeCompare(right.file));
  };
  const numbered = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`dir/${i}.txt`, `line ${i}\n`]));
  const expectRemoved = async (indexFiles: string[]) => {
    expect(indexFiles.length).toBeGreaterThan(0);
    for (const indexFile of indexFiles) {
      await expect(access(path.dirname(indexFile))).rejects.toThrow();
    }
  };

  test("reads 100 files with two commands", async () => {
    await withRepository(numbered(100), async (root, files) => {
      const { runner, commands } = recordingRunner();
      const result = await read(runner, root, files);
      expect(commands).toEqual(["rev-parse", "batch"]);
      expect(result).toHaveLength(100);
    });
  });

  for (const objectFormat of ["sha1", "sha256"]) {
    for (const fullIndex of [true, false]) {
      test(`matches single reads in a ${objectFormat} repository, full index ${fullIndex}`, async () => {
        await withRepository(
          {
            "plain.txt": "a\nb\n",
            "empty.txt": "",
            "no-newline.txt": "a\nb",
            "crlf.txt": "a\r\nb\r\n",
            "binary.bin": Buffer.from([0, 1, 2]),
            "looks-like-a-patch.txt":
              "diff --git a/plain.txt b/plain.txt\n\\ No newline\n@@ -1 +1 @@\n",
            "with space/a b.txt": "x\n",
            "\u00e9-nfc.txt": "x\n",
            "-dash": "x\n",
            ".gitattributes":
              "*.up filter=up\n*.nodiff -diff\n*.eol text eol=crlf\n*.conv diff=conv\n",
            "a.up": "filtered\n",
            "a.nodiff": "text\n",
            "a.eol": "a\r\nb\r\n",
            "a.conv": "one\ntwo\n",
          },
          async (root, files) => {
            await git(root, "config", "filter.up.clean", "tr a-z A-Z");
            await git(root, "config", "diff.conv.textconv", "head -n 1");
            await git(root, "config", "core.fileMode", "false");
            await chmod(path.join(root, "plain.txt"), 0o755);
            const { runner, commands } = recordingRunner();
            const result = await read(runner, root, files, fullIndex);
            expect(commands).toEqual(["rev-parse", "batch"]);
            expect(result).toEqual(await readEachAlone(root, files, fullIndex));
          },
          [`--object-format=${objectFormat}`],
        );
      });
    }
  }

  test("leaves the repository unchanged and runs no hook", async () => {
    await withRepository(numbered(6), async (root, files) => {
      await writeFile(path.join(root, "tracked.txt"), "tracked\n");
      await git(root, "add", "tracked.txt");
      await git(root, "config", "core.splitIndex", "true");
      const hook = path.join(root, ".git/hooks/post-index-change");
      await mkdir(path.dirname(hook), { recursive: true });
      await writeFile(hook, '#!/bin/sh\necho ran > "$GIT_DIR/hook-ran"\n', { mode: 0o755 });
      const gitDirectory = path.join(root, ".git");
      const snapshot = async () => ({
        files: (await readdir(gitDirectory, { recursive: true })).sort(),
        index: await readFile(path.join(gitDirectory, "index"), "hex"),
      });
      const before = await snapshot();
      const { runner, commands, indexFiles } = recordingRunner();
      await read(runner, root, files);
      expect(commands).toEqual(["rev-parse", "batch"]);
      expect(await snapshot()).toEqual(before);
      await expectRemoved(indexFiles);
    });
  });

  test("reports a file that disappears before the batch read as a single read does", async () => {
    await withRepository(numbered(6), async (root, files) => {
      const { runner, commands, indexFiles } = recordingRunner(async (args) => {
        if (args[0] === "rev-parse") await rm(path.join(root, files[2]!));
      });
      const error = await read(runner, root, files).catch(String);
      expect(commands).toContain("batch");
      expect(error).toBe(await read(gitRunner, root, [files[2]!]).catch(String));
      await expectRemoved(indexFiles);
    });
  });

  test("removes the temporary index when the read is interrupted", async () => {
    await withRepository(numbered(6), async (root, files) => {
      const indexFiles: string[] = [];
      const program = Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const runner: GitCommandRunner = (directory, args, options) => {
          const indexFile = options?.env?.["GIT_INDEX_FILE"];
          if (!indexFile) return gitRunner(directory, args, options);
          indexFiles.push(indexFile);
          return Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
        };
        const fiber = yield* Effect.forkChild(
          buildFileDiffs(runner, root, files.map(status), "", ""),
        );
        yield* Deferred.await(started);
        yield* Effect.promise(() => access(indexFiles[0]!));
        yield* Fiber.interrupt(fiber);
      });
      await Effect.runPromise(program);
      await expectRemoved(indexFiles);
    });
  });

  test("splits large files over several batches below the output limit", async () => {
    await withRepository(numbered(6), async (root, files) => {
      // Two times 3 MB is the largest patch of a file, so 16 MiB holds two files.
      for (const file of files) await truncate(path.join(root, file), 3_000_000);
      const { runner, commands } = recordingRunner();
      const result = await read(runner, root, files);
      expect(commands).toEqual(["rev-parse", "batch", "batch", "batch"]);
      expect(result).toEqual(await readEachAlone(root, files));
    });
  });

  test("applies the output limit only to the file that exceeds it", async () => {
    const contents = { ...numbered(6), "large.txt": `${"x".repeat(1023)}\n`.repeat(16 * 1024) };
    await withRepository(contents, async (root, files) => {
      const { runner, commands } = recordingRunner();
      await expect(read(runner, root, files)).rejects.toThrow("/dev/null large.txt failed");
      expect(commands).toEqual(["rev-parse", "batch", "single"]);
    });
  });

  test("reads each file alone when an external diff driver writes one of the patches", async () => {
    const contents = { ...numbered(6), ".gitattributes": "3.txt diff=custom\n" };
    await withRepository(contents, async (root, files) => {
      await git(root, "config", "diff.custom.command", "echo +custom");
      const { runner, commands } = recordingRunner();
      const result = await read(runner, root, files);
      expect(commands).toEqual(["rev-parse", "batch", ...files.map(() => "single")]);
      expect(result).toEqual(await readEachAlone(root, files));
    });
  });
});
