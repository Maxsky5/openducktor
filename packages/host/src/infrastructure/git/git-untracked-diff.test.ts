import { describe, expect, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import {
  access,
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
import type { FileStatus, GitFileDiff } from "@openducktor/contracts";
import { Deferred, Effect, Fiber, Logger } from "effect";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createDefaultGitRunner, type GitCommandRunner } from "./git-command-runner";
import { buildFileDiffs } from "./git-diff";

const FILE_COUNT = 12;
const gitRunner = createDefaultGitRunner(() => process.env, { command: "git" });
const git = (root: string, ...args: string[]) => Effect.runPromise(gitRunner(root, args));
const status = (file: string): FileStatus => ({ path: file, status: "untracked", staged: false });
const numbered = (count = FILE_COUNT) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`dir/${i}.txt`, `line ${i}\n`]));

type Options = Parameters<GitCommandRunner>[2];
const kindOf = (args: string[], options: Options): string => {
  if (args.includes("--no-index")) return "single";
  if (args.includes("check-attr")) return "check-attr";
  return options?.env?.["GIT_INDEX_FILE"] && args.includes("diff") ? "batch" : args[0]!;
};
/** Records each command and the temporary index of each batch. */
const recordingRunner = (batch: GitCommandRunner = gitRunner) => {
  const commands: string[] = [];
  const indexFiles: string[] = [];
  const runner: GitCommandRunner = (directory, args, options) => {
    const kind = kindOf(args, options);
    commands.push(kind);
    if (kind !== "batch") return gitRunner(directory, args, options);
    indexFiles.push(options!.env!["GIT_INDEX_FILE"]!);
    return batch(directory, args, options);
  };
  const count = (kind: string) => commands.filter((command) => command === kind).length;
  return { runner, commands, indexFiles, count };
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
const expectRemoved = async (indexFiles: string[]) => {
  expect(indexFiles.length).toBeGreaterThan(0);
  for (const indexFile of indexFiles) {
    await expect(access(path.dirname(indexFile))).rejects.toThrow();
  }
};
const addedLines = (diff: GitFileDiff | undefined) =>
  diff?.diff.split("\n").filter((line) => /^\+(?!\+\+ )/.test(line)).length;

describe("many untracked files", () => {
  test("reads 100 files with one diff command", async () => {
    await withRepository(numbered(100), async (root, files) => {
      const { runner, commands } = recordingRunner();
      const result = await read(runner, root, files);
      expect(commands.toSorted()).toEqual(["batch", "check-attr", "config", "rev-parse"]);
      expect(result).toHaveLength(100);
    });
  });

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
            expect(count("batch")).toBe(1);
            // Git changes the content of only these files, or a program can.
            expect(count("single")).toBe(Object.keys(special).length);
          },
          [`--object-format=${objectFormat}`],
        );
      });
    }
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
  ] as const) {
    test(`uses no batch when ${key} is set`, async () => {
      await withRepository(numbered(), async (root, files) => {
        await git(root, "config", key, value);
        const { runner, count } = recordingRunner();
        await read(runner, root, files).catch(() => {});
        expect(count("batch")).toBe(0);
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

  test("starts no file system monitor with the temporary index", async () => {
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
      expect(count("batch")).toBe(1);
      await expect(access(log)).rejects.toThrow();
    });
  });

  test("leaves the repository unchanged and runs no hook", async () => {
    await withRepository(numbered(), async (root, files) => {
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
      const { runner, count, indexFiles } = recordingRunner();
      await read(runner, root, files);
      expect(count("batch")).toBe(1);
      expect(await snapshot()).toEqual(before);
      await expectRemoved(indexFiles);
    });
  });

  for (const [name, before, after] of [
    ["one line becomes two", "one\n", "one\ntwo\n"],
    ["an empty file gets content", "", "new\n"],
  ] as const) {
    test(`shows counts that match the patch when ${name} during the read`, async () => {
      await withRepository({ ...numbered(), "changing.txt": before }, async (root, files) => {
        // Git reads all files for the counts first, and then again for the patches.
        const { runner } = recordingRunner((directory, args, options) =>
          Effect.gen(function* () {
            const counts = args.includes("--numstat")
              ? yield* gitRunner(
                  directory,
                  args.filter((arg) => arg !== "--patch"),
                  options,
                )
              : null;
            yield* Effect.promise(() => writeFile(path.join(root, "changing.txt"), after));
            const patch = yield* gitRunner(
              directory,
              args.filter((arg) => arg !== "--numstat" && arg !== "-z"),
              options,
            );
            return counts ? { ...patch, stdout: `${counts.stdout}\0${patch.stdout}` } : patch;
          }),
        );
        const diffs = await read(runner, root, files);
        const changed = diffs.find((diff) => diff.file === "changing.txt");
        expect(changed?.additions).toBe(after.split("\n").length - 1);
        expect(addedLines(changed)).toBe(changed?.additions);
        expect(diffs).toEqual(await readEachAlone(root, files));
      });
    });
  }

  test("rejects patch text that is not the content of the named object", async () => {
    await withRepository(numbered(), async (root, files) => {
      const { runner, count } = recordingRunner((directory, args, options) =>
        gitRunner(directory, args, options).pipe(
          Effect.map((result) => ({
            ...result,
            stdout: result.stdout.replace("+line 3\n", "+LINE 3\n"),
          })),
        ),
      );
      expect(await read(runner, root, files)).toEqual(await readEachAlone(root, files));
      expect(count("single")).toBe(1);
    });
  });

  test("rejects a binary file with an object ID that is not the content on the disk", async () => {
    const contents = { ...numbered(), "binary.bin": Buffer.from([0, 1, 2]) };
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner((directory, args, options) =>
        gitRunner(directory, args, options).pipe(
          Effect.tap(() =>
            Effect.promise(() => writeFile(path.join(root, "binary.bin"), Buffer.from([0, 1, 3]))),
          ),
        ),
      );
      expect(await read(runner, root, files)).toEqual(await readEachAlone(root, files));
      expect(count("single")).toBe(1);
    });
  });

  test("uses no batch when the environment names an external diff program", async () => {
    await withRepository(numbered(), async (root, files) => {
      const environmentRunner = createDefaultGitRunner(
        () => ({ ...process.env, GIT_EXTERNAL_DIFF: "echo" }),
        { command: "git" },
      );
      const commands: string[] = [];
      const runner: GitCommandRunner = (directory, args, options) => {
        commands.push(kindOf(args, options));
        return environmentRunner(directory, args, options);
      };
      await expect(read(runner, root, files)).rejects.toThrow("no matching diff entry");
      expect(commands).not.toContain("batch");
    });
  });

  test("reports a file that disappears before the batch read as a single read does", async () => {
    await withRepository(numbered(), async (root, files) => {
      const { runner, count, indexFiles } = recordingRunner((directory, args, options) =>
        Effect.promise(() => rm(path.join(root, files[2]!))).pipe(
          Effect.andThen(gitRunner(directory, args, options)),
        ),
      );
      const error = await read(runner, root, files).catch(String);
      expect(count("batch")).toBe(1);
      expect(error).toBe(await read(gitRunner, root, [files[2]!]).catch(String));
      await expectRemoved(indexFiles);
    });
  });

  test("removes the temporary index when the read is interrupted", async () => {
    await withRepository(numbered(), async (root, files) => {
      const program = Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const { runner, indexFiles } = recordingRunner(() =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
        );
        const fiber = yield* Effect.forkChild(
          buildFileDiffs(runner, root, files.map(status), "", ""),
        );
        yield* Deferred.await(started);
        yield* Effect.promise(() => access(indexFiles[0]!));
        yield* Fiber.interrupt(fiber);
        return indexFiles;
      });
      await expectRemoved(await Effect.runPromise(program));
    });
  });

  /** Runs with a temporary folder that the test chooses. */
  const withTemporaryFolder = async <T>(folder: string, run: () => Promise<T>): Promise<T> => {
    const names = ["TMPDIR", "TMP", "TEMP"];
    const saved = names.map((name) => [name, process.env[name]] as const);
    try {
      for (const name of names) process.env[name] = folder;
      return await run();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };

  for (const command of ["rev-parse", "config", "check-attr", "diff"]) {
    test(`fails the read with the Git error when git ${command} of the batch fails`, async () => {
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
        const error = await read(runner, root, files).catch(String);
        expect(error).toContain(
          `Could not read the untracked files. git ${command} failed (exit 128): fatal: the disk is broken`,
        );
        expect(error).toContain("then refresh the changes");
        expect(error).not.toContain("a note about one file");
        expect(singles).toBe(0);
      });
    });
  }

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names the file that Git cannot read",
    async () => {
      await withRepository(numbered(), async (root, files) => {
        await chmod(path.join(root, files[3]!), 0o000);
        const { runner, count, indexFiles } = recordingRunner();
        const error = await read(runner, root, files).catch(String);
        expect(error).toContain("Permission denied");
        expect(error).toContain(files[3]!);
        expect(count("single")).toBe(0);
        await expectRemoved(indexFiles);
      });
    },
  );

  test("fails the read when the temporary folder is missing", async () => {
    await withRepository(numbered(), async (root, files) => {
      const missing = path.join(root, "missing");
      const { runner, count } = recordingRunner();
      const error = await withTemporaryFolder(missing, () =>
        read(runner, root, files).catch(String),
      );
      expect(error).toContain(
        `OpenDucktor cannot create a folder in the temporary folder ${missing}`,
      );
      expect(error).toContain("Make sure that this folder exists");
      expect(count("single")).toBe(0);
    });
  });

  test("fails the read when the temporary index cannot be written", async () => {
    await withRepository(numbered(), async (root, files) => {
      const { runner, count } = recordingRunner();
      const write = spyOn(fsPromises, "writeFile").mockRejectedValue(
        new Error("ENOSPC: no space left on device"),
      );
      try {
        const error = await read(runner, root, files).catch(String);
        expect(error).toContain("OpenDucktor cannot write a Git index in the temporary folder");
        expect(error).toContain("no space left on device");
        expect(count("single")).toBe(0);
      } finally {
        write.mockRestore();
      }
    });
  });

  test("keeps the result when the temporary folder cannot be removed", async () => {
    await withRepository(numbered(), async (root, files) => {
      const { runner, count, indexFiles } = recordingRunner();
      const remove = spyOn(fsPromises, "rm").mockRejectedValue(new Error("EBUSY: resource busy"));
      const warnings: string[] = [];
      const logger = Logger.make(({ message }) => warnings.push(String(message)));
      try {
        const result = await Effect.runPromise(
          buildFileDiffs(runner, root, files.map(status), "", "").pipe(
            Effect.provide(Logger.layer([logger])),
          ),
        );
        expect(result).toHaveLength(files.length);
        expect(count("single")).toBe(0);
        expect(warnings.join()).toContain("EBUSY: resource busy");
      } finally {
        remove.mockRestore();
        await rm(path.dirname(indexFiles[0]!), { recursive: true, force: true });
      }
    });
  });

  test("needs no temporary folder when a rule sends each file to a single read", async () => {
    const contents = { ...numbered(), ".gitattributes": "* filter=none\n" };
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner();
      const result = await withTemporaryFolder(path.join(root, "missing"), () =>
        read(runner, root, files),
      );
      expect(result).toEqual(await readEachAlone(root, files));
      expect(count("single")).toBe(files.length);
    });
  });

  test("keeps a batch below the output limit when no byte is UTF-8 text", async () => {
    // The host decodes each of these bytes to three bytes, 21.6 MB for all files.
    const content = Buffer.concat(
      Array.from({ length: 600 }, () =>
        Buffer.concat([Buffer.alloc(999, 0xe9), Buffer.from("\n")]),
      ),
    );
    const contents = Object.fromEntries(Object.keys(numbered()).map((file) => [file, content]));
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner();
      expect(await read(runner, root, files)).toHaveLength(files.length);
      expect(count("batch")).toBe(2);
      expect(count("single")).toBe(files.length);
    });
  });

  test("splits large files over several batches below the output limit", async () => {
    // Three times 1.5 MB is the largest patch of a file, so 16 MiB holds three files.
    const large = `${"x".repeat(1023)}\n`.repeat(1465);
    const contents = Object.fromEntries(Object.keys(numbered()).map((file) => [file, large]));
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner();
      const result = await read(runner, root, files);
      expect(count("batch")).toBe(4);
      expect(count("single")).toBe(0);
      expect(result.map((diff) => diff.additions)).toEqual(files.map(() => 1465));
    });
  });

  test("applies the output limit only to the file that exceeds it", async () => {
    const contents = { ...numbered(), "large.txt": `${"x".repeat(1023)}\n`.repeat(16 * 1024) };
    await withRepository(contents, async (root, files) => {
      const { runner, count } = recordingRunner();
      await expect(read(runner, root, files)).rejects.toThrow("/dev/null large.txt failed");
      expect(count("batch")).toBe(1);
      expect(count("single")).toBe(1);
    });
  });

  test("keeps about as much memory for the results as single reads do", async () => {
    const content = `${"x".repeat(1023)}\n`.repeat(400);
    const contents = Object.fromEntries(
      Object.keys(numbered(30)).map((file) => [`a-long-directory-name/${file}`, content]),
    );
    await withRepository(contents, async (root, files) => {
      const fixture = path.join(import.meta.dir, "../../testing/untracked-diff-memory.fixture.ts");
      const keptBytes = async (mode: "together" | "alone") => {
        const child = Bun.spawn([process.execPath, fixture, mode, root, ...files], {
          stderr: "inherit",
        });
        const report = JSON.parse(await new Response(child.stdout).text());
        expect(report.count).toBe(files.length);
        return report.kept;
      };
      const [together, alone] = await Promise.all([keptBytes("together"), keptBytes("alone")]);
      // A string that is cut out of the batch output keeps the whole output, a second copy.
      expect(together).toBeLessThan(1.5 * alone);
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

  test("shows a link to a file that the user cannot read", async () => {
    await withRepository(numbered(), async (root, files) => {
      const target = path.join(root, ".git", "secret");
      await writeFile(target, "secret\n");
      await symlink(target, path.join(root, "link"));
      const all = [...files, "link"];
      await chmod(target, 0o000);
      const { runner, count } = recordingRunner();
      expect(await read(runner, root, all)).toEqual(await readEachAlone(root, all));
      expect(count("batch")).toBe(1);
      expect(count("single")).toBe(1);
    });
  });
});
