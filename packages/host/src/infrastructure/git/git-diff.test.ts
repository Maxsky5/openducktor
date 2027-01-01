import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileStatus, GitFileDiff } from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import fixtures from "./fixtures/no-index-diffs.json";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createDefaultGitRunner, type GitCommandRunner } from "./git-command-runner";
import { buildFileDiffs } from "./git-diff";
import { patchBudget } from "./git-patch-stream";
import { loadUntrackedDiffs } from "./git-untracked-diff";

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
    await removeTestDirectory(root);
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
      const files = new Map([[fixture.file, { path: fixture.file, isFile: true }]]);
      await expect(
        Effect.runPromise(loadUntrackedDiffs(runner, "/repo", files, false, patchBudget())),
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

test("reads a file that becomes a symbolic link as one changed file", async () => {
  const diff = [
    "diff --git a/link.txt b/link.txt",
    "deleted file mode 100644",
    "index 814f4a4..0000000",
    "--- a/link.txt",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
    "-one",
    "-two",
    "diff --git a/link.txt b/link.txt",
    "new file mode 120000",
    "index 0000000..d5f0edd",
    "--- /dev/null",
    "+++ b/link.txt",
    "@@ -0,0 +1 @@",
    "+target.txt",
    "\\ No newline at end of file",
    "diff --git a/other.txt b/other.txt",
    "deleted file mode 100644",
    "index 814f4a4..0000000",
    "--- a/other.txt",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-one",
    "",
  ].join("\n");
  const runner: GitCommandRunner = () => Effect.die("reads no file");

  const files = await Effect.runPromise(
    buildFileDiffs(runner, "/repo", [], "1\t2\tlink.txt\0" + "0\t1\tother.txt\0", diff),
  );

  expect(
    files.map(({ file, type, additions, deletions }) => [file, type, additions, deletions]),
  ).toEqual([
    ["link.txt", "modified", 1, 2],
    ["other.txt", "deleted", 0, 1],
  ]);
  expect(files[0]?.diff).toBe(
    [
      "diff --git a/link.txt b/link.txt",
      "old mode 100644",
      "new mode 120000",
      "--- a/link.txt",
      "+++ b/link.txt",
      "@@ -1,2 +1 @@",
      "-one",
      "-two",
      "+target.txt",
      "\\ No newline at end of file",
      "",
      "",
    ].join("\n"),
  );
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
      ).resolves.toEqual([]);
    },
  );
});

test("returns sorted file diffs with additions and deletions", async () => {
  const fullDiff = [
    "diff --git a/src/b.ts b/src/b.ts",
    "index 123..456 100644",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ -1 +1,2 @@",
    " old",
    "+new",
    "+line",
    "diff --git a/src/a.ts b/src/a.ts",
    "new file mode 100644",
    "index 000..789",
    "--- /dev/null",
    "+++ b/src/a.ts",
    "@@ -0,0 +1 @@",
    "+first",
    "",
  ].join("\n");
  const runner: GitCommandRunner = () => Effect.die("Unexpected Git call");
  const numstat = "2\t0\tsrc/b.ts\x001\t0\tsrc/a.ts\x00";
  await expect(
    Effect.runPromise(buildFileDiffs(runner, "/repo", [], numstat, fullDiff)),
  ).resolves.toEqual([
    {
      file: "src/a.ts",
      type: "added",
      additions: 1,
      deletions: 0,
      diff: expect.stringContaining("new file mode"),
    },
    {
      file: "src/b.ts",
      type: "modified",
      additions: 2,
      deletions: 0,
      diff: expect.stringContaining("@@ -1 +1,2 @@"),
    },
  ]);
});
