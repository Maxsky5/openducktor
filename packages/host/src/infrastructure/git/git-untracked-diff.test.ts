import { describe, expect, test } from "bun:test";
import {
  access,
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileStatus } from "@openducktor/contracts";
import { Effect } from "effect";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createDefaultGitRunner, type GitCommandRunner } from "./git-command-runner";
import { buildFileDiffs } from "./git-diff";

const FILE_COUNT = 12;
const gitRunner = createDefaultGitRunner(() => process.env, { command: "git" });
const git = (root: string, ...args: string[]) => Effect.runPromise(gitRunner(root, args));
const status = (file: string): FileStatus => ({ path: file, status: "untracked", staged: false });
const numbered = (count = FILE_COUNT) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`dir/${i}.txt`, `line ${i}\n`]));

const kindOf = (args: string[]): string => {
  if (args.includes("--no-index")) return "single";
  return args.find((arg) => /^[a-z]/.test(arg) && !arg.startsWith("core.")) ?? "";
};
/** Records each command. `hashObject` stands in for the command that checks the batch. */
const recordingRunner = (hashObject: GitCommandRunner = gitRunner) => {
  const commands: string[] = [];
  const runner: GitCommandRunner = (directory, args, options) => {
    const kind = kindOf(args);
    commands.push(kind);
    return (kind === "hash-object" ? hashObject : gitRunner)(directory, args, options);
  };
  const count = (kind: string) => commands.filter((command) => command === kind).length;
  return { runner, commands, count };
};
const withRepository = async (
  contents: Record<string, string | Buffer>,
  run: (root: string, files: string[]) => Promise<void>,
  initArgs: string[] = [],
) => {
  const root = await mkdtemp(path.join(tmpdir(), "odt-untracked-batch-"));
  try {
    await git(root, "init", "--quiet", ...initArgs);
    await git(root, "config", "core.autocrlf", "false");
    for (const [file, content] of Object.entries(contents)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), content);
    }
    await run(root, Object.keys(contents));
  } finally {
    await removeTestDirectory(root);
  }
};
const read = (runner: GitCommandRunner, root: string, files: string[], fullIndex = true) =>
  Effect.runPromise(buildFileDiffs(runner, root, files.map(status), "", "", { fullIndex }));
/** One file alone never uses a batch, so these reads give the expected output. */
const readEachAlone = async (root: string, files: string[], fullIndex = true) => {
  const diffs = await Promise.all(files.map((file) => read(gitRunner, root, [file], fullIndex)));
  return diffs.flat().sort((left, right) => left.file.localeCompare(right.file));
};
const isRestrictedUser = process.platform !== "win32" && process.getuid?.() !== 0;

describe("many untracked files", () => {
  for (const [fullIndex, expected] of [
    [true, ["check-attr", "config", "hash-object"]],
    [false, ["check-attr", "config", "hash-object", "rev-parse"]],
  ] as const) {
    test(`reads 100 files with ${expected.length} commands, full index ${fullIndex}`, async () => {
      await withRepository(numbered(100), async (root, files) => {
        const { runner, commands } = recordingRunner();
        const result = await read(runner, root, files, fullIndex);
        expect(commands.toSorted()).toEqual([...expected]);
        expect(result).toHaveLength(100);
      });
    });
  }

  for (const objectFormat of ["sha1", "sha256"]) {
    for (const fullIndex of [true, false]) {
      test(`matches single reads in a ${objectFormat} repository, full index ${fullIndex}`, async () => {
        const plain = {
          "plain.txt": "a\nb\n",
          "empty.txt": "",
          "no-newline.txt": "a\nb",
          "plus.txt": "+a\n++b\n\n+\n",
          "looks-like-a-patch.txt":
            "diff --git a/plain.txt b/plain.txt\n\\ No newline\n@@ -1 +1 @@\n",
          "binary.bin": Buffer.from([0, 1, 2]),
          "separators.txt": "a\u2028b\u2029c\rd\n+e\n",
          "bom.txt": "\ufefftext\n",
          "with space/a b.txt": "x\n",
          "\u00e9-nfc.txt": "x\n",
          "-dash": "x\n",
          "auto.text": "line feeds only\n",
          ".gitattributes":
            "*.text text=auto\n*.crlf text\n*.up filter=up\n*.id ident\n*.u16 working-tree-encoding=UTF-16LE\n*.conv diff=conv\n*.nodiff -diff\n",
        };
        const special = {
          "a.crlf": "a\r\nb\r\n",
          "a.up": "filtered\n",
          "a.id": "$Id: 1 $\n",
          "a.u16": Buffer.from("hi\n", "utf16le"),
          "a.conv": "one\ntwo\n",
          "a.nodiff": "text\n",
          "latin1.txt": Buffer.from([0xe9, 0x0a]),
        };
        await withRepository(
          { ...plain, ...special },
          async (root, files) => {
            await git(root, "config", "filter.up.clean", "tr a-z A-Z");
            await git(root, "config", "diff.conv.textconv", "head -n 1");
            await git(root, "config", "core.fileMode", "false");
            await chmod(path.join(root, "plain.txt"), 0o755);
            const { runner, count } = recordingRunner();
            const result = await read(runner, root, files, fullIndex);
            expect(result).toEqual(await readEachAlone(root, files, fullIndex));
            expect(count("hash-object")).toBe(1);
            // Git changes the content of only these files, or a program can.
            expect(count("single")).toBe(Object.keys(special).length);
          },
          [`--object-format=${objectFormat}`],
        );
      });
    }
  }

  for (const quotePath of ["true", "false"]) {
    // Windows forbids these characters in file names.
    test.skipIf(process.platform === "win32")(
      `writes paths as Git does with core.quotePath ${quotePath}`,
      async () => {
        const names = [
          "a b",
          "\u00e9 e",
          "\u65e5\u672c",
          "\u{1f600}",
          'q"q',
          "b\\b",
          "t\tt",
          "n\nn",
          "r\r",
          "\u0001",
          "\u007f",
          "b/ b/x",
        ];
        const contents = Object.fromEntries(names.map((name) => [name, "x\n"]));
        await withRepository(contents, async (root, files) => {
          await git(root, "config", "core.quotePath", quotePath);
          const { runner, count } = recordingRunner();
          expect(await read(runner, root, files)).toEqual(await readEachAlone(root, files));
          expect(count("single")).toBe(0);
        });
      },
    );
  }

  test("keeps CRLF text in the batch when Git converts no line endings", async () => {
    const contents = { ...numbered(), "crlf.txt": "a\r\nb\r\n" };
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner();
      expect(await read(runner, root, files)).toEqual(await readEachAlone(root, files));
      expect(count("single")).toBe(0);
    });
  });

  for (const [key, value] of [
    ["diff.default.textconv", "head -c 2"],
    ["diff.external", "echo"],
    ["diff.orderFile", "missing"],
    ["core.bigFileThreshold", "1"],
    ["color.ui", "always"],
  ] as const) {
    test(`uses no batch when ${key} is ${value}`, async () => {
      await withRepository(numbered(), async (root, files) => {
        await git(root, "config", key, value);
        const { runner, count } = recordingRunner();
        await read(runner, root, files).catch(() => {});
        expect(count("hash-object")).toBe(0);
        expect(count("single")).toBeGreaterThan(0);
      });
    });
  }

  test("reads a file alone when an attribute value has the name of an attribute state", async () => {
    const attributes = "1.txt filter=unspecified\n2.txt filter=unset\n3.txt diff=set\n";
    const contents = { ...numbered(), ".gitattributes": attributes };
    await withRepository(contents, async (root, files) => {
      for (const name of ["unspecified", "unset"])
        await git(root, "config", `filter.${name}.clean`, "tr a-z A-Z");
      await git(root, "config", "diff.set.textconv", "sed -e s/l/L/");
      const { runner, count } = recordingRunner();
      expect(await read(runner, root, files)).toEqual(await readEachAlone(root, files));
      expect(count("single")).toBe(3);
    });
  });

  test("starts no file system monitor", async () => {
    await withRepository(numbered(), async (root, files) => {
      const log = path.join(root, ".git", "monitor.log");
      const monitor = path.join(root, ".git", "monitor.sh");
      await writeFile(
        monitor,
        `#!/bin/sh\necho "$GIT_INDEX_FILE" >> "${log}"\nprintf 'token\\0/\\0'\n`,
      );
      await chmod(monitor, 0o755);
      await git(root, "config", "core.fsmonitor", monitor);
      const { runner, count } = recordingRunner();
      expect(await read(runner, root, files)).toHaveLength(FILE_COUNT);
      expect(count("hash-object")).toBe(1);
      await expect(access(log)).rejects.toThrow();
    });
  });

  test("leaves the repository unchanged and runs no hook", async () => {
    await withRepository(numbered(), async (root, files) => {
      await writeFile(path.join(root, "tracked.txt"), "tracked\n");
      await git(root, "add", "tracked.txt");
      const hook = path.join(root, ".git/hooks/post-index-change");
      await mkdir(path.dirname(hook), { recursive: true });
      await writeFile(hook, '#!/bin/sh\necho ran > "$GIT_DIR/hook-ran"\n', { mode: 0o755 });
      const gitDirectory = path.join(root, ".git");
      const snapshot = async () => ({
        files: (await readdir(gitDirectory, { recursive: true })).sort(),
        index: await readFile(path.join(gitDirectory, "index"), "hex"),
      });
      const before = await snapshot();
      const { runner, count } = recordingRunner();
      await read(runner, root, files, false);
      expect(count("single")).toBe(0);
      expect(await snapshot()).toEqual(before);
    });
  });

  for (const [name, before, added] of [
    ["one line becomes two", "one\n", "two\n"],
    ["an empty file gets content", "", "new\n"],
    ["a file grows by many megabytes", "one\n", `${"x".repeat(1023)}\n`.repeat(9 * 1024)],
  ] as const) {
    test(`shows the new text when ${name} during the read`, async () => {
      await withRepository({ ...numbered(), "changing.txt": before }, async (root, files) => {
        const { runner, count } = recordingRunner((directory, args, options) =>
          Effect.promise(() => appendFile(path.join(root, "changing.txt"), added)).pipe(
            Effect.andThen(gitRunner(directory, args, options)),
          ),
        );
        const diffs = await read(runner, root, files);
        expect(count("single")).toBe(1);
        expect(diffs).toEqual(await readEachAlone(root, files));
      });
    });
  }

  test("uses no batch when the environment names an external diff program", async () => {
    await withRepository(numbered(), async (root, files) => {
      const environmentRunner = createDefaultGitRunner(
        () => ({ ...process.env, GIT_EXTERNAL_DIFF: "echo" }),
        { command: "git" },
      );
      const commands: string[] = [];
      const runner: GitCommandRunner = (directory, args, options) => {
        commands.push(kindOf(args));
        return environmentRunner(directory, args, options);
      };
      await expect(read(runner, root, files)).rejects.toThrow("no matching diff entry");
      expect(commands).not.toContain("hash-object");
    });
  });

  test("skips a missing file and keeps dangling and circular links", async () => {
    await withRepository({ "kept.txt": "kept" }, async (root) => {
      await symlink("gone.txt", path.join(root, "link"));
      await symlink("loop", path.join(root, "loop"));
      const diffs = await read(gitRunner, root, ["gone.txt", "kept.txt", "link", "loop"]);
      expect(diffs.map((diff) => diff.file)).toEqual(["kept.txt", "link", "loop"]);
      expect(diffs[1]?.diff).toContain("+gone.txt");
      expect(diffs[2]?.diff).toContain("+loop");
    });
  });

  test("reports a file that disappears after inspection during a batch read", async () => {
    await withRepository(numbered(), async (root, files) => {
      // The batch starts two commands at the same time. Windows rejects a second removal of a file
      // while the first one is in progress, so all commands wait for one removal.
      let removal: Promise<void> | undefined;
      const runner: GitCommandRunner = (directory, args, options) =>
        Effect.promise(() => (removal ??= rm(path.join(root, files[2]!)))).pipe(
          Effect.andThen(gitRunner(directory, args, options)),
        );
      await expect(read(runner, root, files)).rejects.toThrow(files[2]!);
    });
  });

  for (const command of ["config", "check-attr", "hash-object", "rev-parse"]) {
    test(`fails the read with the Git error when git ${command} fails`, async () => {
      await withRepository(numbered(), async (root, files) => {
        let singles = 0;
        const runner: GitCommandRunner = (directory, args, options) => {
          if (args.includes("--no-index")) singles += 1;
          else if (args.includes(command)) {
            const stderr = "warning: a note about one file\nfatal: the disk is broken\n";
            return Effect.succeed({ ok: false, exitCode: 128, stdout: "", stderr });
          }
          return gitRunner(directory, args, options);
        };
        const error = await read(runner, root, files, false).catch(String);
        expect(error).toContain(
          `Could not read the untracked files. git ${command} failed (exit 128): fatal: the disk is broken`,
        );
        expect(error).toContain("then refresh the changes");
        expect(error).not.toContain("a note about one file");
        expect(singles).toBe(0);
      });
    });
  }

  test.skipIf(!isRestrictedUser)("names the file that the host cannot read", async () => {
    await withRepository(numbered(), async (root, files) => {
      await chmod(path.join(root, files[3]!), 0o000);
      const { runner, count } = recordingRunner();
      const error = await read(runner, root, files).catch(String);
      expect(error).toContain(`Could not read the untracked file ${files[3]}`);
      expect(error).toContain("permission denied");
      expect(count("single")).toBe(0);
    });
  });

  test("matches Git across batch blocks with short lines and UTF-8 characters", async () => {
    const contents = { ...numbered(), "dense.txt": "\n".repeat(262143) + "é\nend" };
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner();
      const result = await read(runner, root, files);
      const entry = result.find((row) => row.file === "dense.txt");
      expect(entry).toMatchObject({ additions: 262145, diff: "" });
      expect(entry).toEqual((await read(gitRunner, root, ["dense.txt"]))[0]);
      expect(count("single")).toBe(0);
    });
  });

  test("retains the counts and hash of a large file alongside a batch of small files", async () => {
    const contents = { ...numbered(), "large.txt": `${"x".repeat(1023)}\n`.repeat(16 * 1024) };
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner();
      const result = await read(runner, root, files);
      expect(result).toHaveLength(files.length);
      expect(result.find((row) => row.file === "large.txt")).toMatchObject({
        additions: 16384,
        diff: "",
        deferredPatch: { bytes: expect.any(Number), hash: expect.any(String), untracked: true },
      });
      expect(count("hash-object")).toBe(1);
      expect(count("single")).toBe(1);
    });
  });

  test("reads links alone, because a link holds a path and not text", async () => {
    await withRepository(numbered(), async (root, files) => {
      await symlink("dir/0.txt", path.join(root, "link"));
      const all = [...files, "link"];
      const { runner, count } = recordingRunner();
      expect(await read(runner, root, all)).toEqual(await readEachAlone(root, all));
      expect(count("single")).toBe(1);
    });
  });

  test.skipIf(!isRestrictedUser)(
    "shows a link into an inaccessible folder but fails a direct read",
    async () => {
      await withRepository({ "private/file": "secret" }, async (root) => {
        const directory = path.join(root, "private");
        await symlink("private/file", path.join(root, "link"));
        await chmod(directory, 0o000);
        try {
          const [link] = await read(gitRunner, root, ["link"]);
          expect(link?.diff).toContain("+private/file");
          await expect(read(gitRunner, root, ["private/file"])).rejects.toMatchObject({
            cause: { code: "EACCES" },
          });
        } finally {
          await chmod(directory, 0o700);
        }
      });
    },
  );

  test("shows a link to a file that the user cannot read", async () => {
    await withRepository(numbered(), async (root, files) => {
      const target = path.join(root, ".git", "secret");
      await writeFile(target, "secret\n");
      await symlink(target, path.join(root, "link"));
      const all = [...files, "link"];
      await chmod(target, 0o000);
      const { runner, count } = recordingRunner();
      expect(await read(runner, root, all)).toEqual(await readEachAlone(root, all));
      expect(count("hash-object")).toBe(1);
      expect(count("single")).toBe(1);
    });
  });
});
