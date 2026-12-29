import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { GitLocalChanges } from "@openducktor/contracts";
import { Effect } from "effect";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createGitCliAdapter } from "../../adapters/git/git-cli-adapter";
import {
  createDefaultGitRunner,
  type GitCommandRunner,
} from "../../infrastructure/git/git-command-runner";
import { STALE_SELECTION_MESSAGE } from "../../infrastructure/git/git-local-changes";
import { gitFixtureCommand, gitFixtureEnv } from "../../test-support/git-repository-fixture";
import { createCheckoutGitService, gitTestCheckout } from "./test-support/git-service";

// These tests start many real Git processes, which start slowly on Windows runners.
const GIT_TEST_TIMEOUT_MS = 30_000;
/** More untracked files than the panel reads one by one. */
const FILE_COUNT = 12;

let root = "";
let repo = "";
const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync(gitFixtureCommand, args, {
    cwd,
    encoding: "utf8",
    env: gitFixtureEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
const git = (...args: string[]) => gitIn(repo, ...args);
const service = createCheckoutGitService(
  createGitCliAdapter({
    resolveCommand: () => Effect.succeed(gitFixtureCommand),
    readEnv: () => gitFixtureEnv,
  }),
  () => repo,
);
/** Gives `new3.txt` a filter only while Git reads a batch, as an attribute edit at that moment does. */
const createServiceWithLateFilter = () => {
  const runner = createDefaultGitRunner(() => gitFixtureEnv, { command: gitFixtureCommand });
  const attributes = () => path.join(repo, ".git", "info", "attributes");
  let batches = 0;
  const lateFilterRunner: GitCommandRunner = (directory, args, options) => {
    if (args[0] !== "hash-object") {
      return runner(directory, args, options);
    }
    batches += 1;
    return Effect.promise(() => writeFile(attributes(), "new3.txt filter=late\n")).pipe(
      Effect.andThen(runner(directory, args, options)),
      Effect.ensuring(Effect.promise(() => rm(attributes()))),
    );
  };
  const lateFilterService = createCheckoutGitService(
    createGitCliAdapter({ runner: lateFilterRunner }),
    () => repo,
  );
  return { service: lateFilterService, batchCount: () => batches };
};
const localChanges = () => Effect.runPromise(service.getLocalChanges(gitTestCheckout));

const initRepository = async (directory: string) => {
  await mkdir(directory);
  gitIn(directory, "init", "--quiet", "--initial-branch=main", "--template=");
  for (const [key, value] of [
    ["user.name", "Untracked Changes Test"],
    ["user.email", "untracked@example.invalid"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ] as const) {
    gitIn(directory, "config", key, value);
  }
  await mkdir(path.join(directory, "kept"));
  await writeFile(path.join(directory, "kept", "tracked.txt"), "tracked\n");
  await mkdir(path.join(directory, "sparse"));
  await writeFile(path.join(directory, "sparse", "tracked.txt"), "sparse\n");
  gitIn(directory, "add", ".");
  gitIn(directory, "commit", "--quiet", "-m", "base");
};
const writeUntracked = async (content = "line\n", count = FILE_COUNT) => {
  for (let index = 0; index < count; index += 1) {
    await writeFile(path.join(repo, `new${index}.txt`), content);
  }
};
const linkFolder = (target: string) => symlink(target, path.join(repo, "link"), "dir");
const changeFile = (changes: GitLocalChanges, action: "stage" | "discard", filePath: string) =>
  Effect.runPromise(
    service.changeSelection({
      ...gitTestCheckout,
      action,
      group: "unstaged",
      selection: { kind: "file", filePath },
      expectedBranch: changes.currentBranch,
      snapshots: { unstaged: changes.unstaged.snapshot, staged: changes.staged.snapshot },
    }),
  );
const objectFiles = async () =>
  (await readdir(path.join(repo, ".git", "objects"), { recursive: true })).sort();

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "git-untracked-changes-"));
  repo = path.join(root, "repo");
});
afterEach(async () => {
  await removeTestDirectory(root);
});

/**
 * Each program shows the same text for `new3.txt` while Git lists it in the index that the program
 * sees. Git never lists the file in the real index.
 */
const hidingPrograms = [
  {
    name: "a clean filter that asks the index",
    attribute: "new3.txt filter=hide\n",
    key: "filter.hide.clean",
    script: `if git ls-files --error-unmatch new3.txt >/dev/null 2>&1; then echo hidden; else cat; fi\n`,
  },
  {
    name: "an external diff driver of one path",
    attribute: "new3.txt diff=hide\n",
    key: "diff.hide.command",
    script: `printf '%s\\n' 'diff --git a/new3.txt b/new3.txt' 'new file mode 100644' 'index 0000000..1111111' '--- /dev/null' '+++ b/new3.txt' '@@ -0,0 +1 @@' '+hidden'\n`,
  },
];

describe("many untracked files", () => {
  for (const program of hidingPrograms) {
    for (const action of ["stage", "discard"] as const) {
      test(
        `rejects ${action} of an unseen edit with ${program.name}`,
        async () => {
          await initRepository(repo);
          await writeUntracked();
          const script = path.join(root, "program.sh");
          await writeFile(script, program.script);
          git("config", program.key, `sh '${script.replaceAll("\\", "/")}'`);
          await mkdir(path.join(repo, ".git", "info"), { recursive: true });
          await writeFile(path.join(repo, ".git", "info", "attributes"), program.attribute);
          const shown = await localChanges();
          expect(shown.unstaged.fileDiffs).toHaveLength(FILE_COUNT);

          await writeFile(path.join(repo, "new3.txt"), "edit\n");
          const result = Effect.runPromise(
            service.changeSelection({
              ...gitTestCheckout,
              action,
              group: "unstaged",
              selection: { kind: "file", filePath: "new3.txt" },
              expectedBranch: shown.currentBranch,
              snapshots: { unstaged: shown.unstaged.snapshot, staged: shown.staged.snapshot },
            }),
          );

          expect(await result.then(() => "accepted", String)).toContain(STALE_SELECTION_MESSAGE);
          expect(await readFile(path.join(repo, "new3.txt"), "utf8")).toBe("edit\n");
          expect(git("diff", "--cached", "--name-only")).toBe("");
        },
        GIT_TEST_TIMEOUT_MS,
      );
    }
  }

  for (const action of ["stage", "discard"] as const) {
    test(
      `rejects ${action} of an unseen edit when a filter that keeps the size appears during the read`,
      async () => {
        await initRepository(repo);
        await writeUntracked();
        await mkdir(path.join(repo, ".git", "info"), { recursive: true });
        // The text of the filter is as long as the first text and as the edit.
        git("config", "filter.late.clean", "echo hide");
        const late = createServiceWithLateFilter();
        const shown = await Effect.runPromise(late.service.getLocalChanges(gitTestCheckout));
        expect(late.batchCount()).toBe(1);

        await writeFile(path.join(repo, "new3.txt"), "edit\n");
        const result = Effect.runPromise(
          late.service.changeSelection({
            ...gitTestCheckout,
            action,
            group: "unstaged",
            selection: { kind: "file", filePath: "new3.txt" },
            expectedBranch: shown.currentBranch,
            snapshots: { unstaged: shown.unstaged.snapshot, staged: shown.staged.snapshot },
          }),
        );

        expect(await result.then(() => "accepted", String)).toContain(STALE_SELECTION_MESSAGE);
        expect(await readFile(path.join(repo, "new3.txt"), "utf8")).toBe("edit\n");
        expect(git("diff", "--cached", "--name-only")).toBe("");
      },
      GIT_TEST_TIMEOUT_MS,
    );
  }

  test(
    "writes no object into a repository with a sparse index",
    async () => {
      await initRepository(repo);
      git("sparse-checkout", "init", "--cone", "--sparse-index");
      git("sparse-checkout", "set", "kept");
      await writeUntracked();
      const before = await objectFiles();

      expect((await localChanges()).unstaged.fileDiffs).toHaveLength(FILE_COUNT);

      expect(await objectFiles()).toEqual(before);
    },
    GIT_TEST_TIMEOUT_MS,
  );

  test(
    "fetches no object into a partial clone",
    async () => {
      const origin = path.join(root, "origin");
      await initRepository(origin);
      gitIn(origin, "config", "uploadpack.allowFilter", "true");
      gitIn(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
      await writeFile(path.join(origin, "empty.txt"), "");
      gitIn(origin, "add", ".");
      gitIn(origin, "commit", "--quiet", "-m", "empty blob");
      gitIn(
        root,
        "clone",
        "--quiet",
        "--filter=blob:none",
        "--no-checkout",
        pathToFileURL(origin).href,
        repo,
      );
      // The clone knows the empty blob of the second commit, but does not hold it.
      git("checkout", "--quiet", "-B", "main", "HEAD~1");
      await mkdir(path.join(repo, ".git", "info"), { recursive: true });
      await writeFile(path.join(repo, ".git", "info", "attributes"), "*.txt text=auto\n");
      // Git looks for the staged version of a file before it changes its CRLF line endings.
      await writeUntracked("line\r\n");
      const before = await objectFiles();

      expect((await localChanges()).unstaged.fileDiffs).toHaveLength(FILE_COUNT);

      expect(await objectFiles()).toEqual(before);
    },
    GIT_TEST_TIMEOUT_MS,
  );
});

describe("untracked folders that Git lists as one entry", () => {
  for (const count of [1, FILE_COUNT]) {
    test(
      `shows a nested repository and a link to a folder beside ${count} other files`,
      async () => {
        await initRepository(repo);
        await initRepository(path.join(repo, "nested"));
        await linkFolder("kept");
        await writeUntracked("line\n", count);

        const { unstaged } = await localChanges();

        expect(unstaged.fileDiffs.map(({ file }) => file).sort()).toEqual(
          unstaged.fileStatuses.map((status) => status.path).sort(),
        );
        expect(unstaged.fileDiffs).toHaveLength(count + 2);
        const diffOf = (name: string) => unstaged.fileDiffs.find(({ file }) => file === name);
        expect(diffOf("nested")).toEqual({
          file: "nested",
          type: "added",
          additions: 0,
          deletions: 0,
          diff: "",
        });
        git("add", "link");
        const gitDiff = git("diff", "--cached", "--", "link").replace(/^index .*\n/mu, "");
        expect(diffOf("link")).toEqual({
          file: "link",
          type: "added",
          additions: 1,
          deletions: 0,
          diff: `${gitDiff}\n`,
        });
      },
      GIT_TEST_TIMEOUT_MS,
    );
  }

  test(
    "discards a link to a folder and keeps the folder",
    async () => {
      await initRepository(repo);
      await linkFolder("kept");

      await changeFile(await localChanges(), "discard", "link");

      await expect(lstat(path.join(repo, "link"))).rejects.toThrow("ENOENT");
      expect(await readFile(path.join(repo, "kept", "tracked.txt"), "utf8")).toBe("tracked\n");
    },
    GIT_TEST_TIMEOUT_MS,
  );

  test(
    "rejects a change to a link that got another target after review",
    async () => {
      await initRepository(repo);
      await linkFolder("kept");
      const shown = await localChanges();
      await rm(path.join(repo, "link"));
      await linkFolder("sparse");

      const result = await changeFile(shown, "stage", "link").then(() => "accepted", String);

      expect(result).toContain(STALE_SELECTION_MESSAGE);
    },
    GIT_TEST_TIMEOUT_MS,
  );

  test(
    "keeps a nested repository that the user discards",
    async () => {
      await initRepository(repo);
      await initRepository(path.join(repo, "nested"));

      const result = await changeFile(await localChanges(), "discard", "nested").then(
        () => "accepted",
        String,
      );

      expect(result).toContain("Git did not delete nested.");
      expect(gitIn(path.join(repo, "nested"), "status", "--porcelain")).toBe("");
    },
    GIT_TEST_TIMEOUT_MS,
  );
});
