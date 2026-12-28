import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import { initGitRepository } from "../../test-support/git-repository-fixture";
import {
  createGitCliAdapter as createEffectGitCliAdapter,
  type GitCommandRunner,
} from "./git-cli-adapter";

const createGitCliAdapter = (...args: Parameters<typeof createEffectGitCliAdapter>) =>
  createEffectGitCliAdapter(...args);
const createRunner =
  (outputs: Record<string, string>): GitCommandRunner =>
  (_workingDirectory, args) =>
    Effect.succeed({
      ok: true,
      stdout: outputs[args.join(" ")] ?? "",
      stderr: "",
    });
describe("createGitCliAdapter", () => {
  test("lists branches with current local branches first and skips remote HEAD refs", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "for-each-ref --format=%(if)%(HEAD)%(then)1%(else)0%(end)%00%(refname:short)%00%(refname)%00%(worktreepath)%00%(symref)%00 refs/heads refs/remotes":
          [
            "0\0origin/HEAD\0refs/remotes/origin/HEAD\0\0",
            "0\0origin/main\0refs/remotes/origin/main\0\0",
            "0\0feature/b\0refs/heads/feature/b\0/other | checkout\nwith newline \0",
            "1\0feature/a\0refs/heads/feature/a\0/repo\0",
            "0\0feature/free\0refs/heads/feature/free\0\0",
          ].join("\n") + "\n",
      }),
    });
    await expect(Effect.runPromise(git.listBranches("/repo"))).resolves.toEqual([
      { name: "feature/a", isCurrent: true, isRemote: false, worktreePath: "/repo" },
      {
        name: "feature/b",
        isCurrent: false,
        isRemote: false,
        worktreePath: "/other | checkout\nwith newline ",
      },
      { name: "feature/free", isCurrent: false, isRemote: false },
      { name: "origin/main", isCurrent: false, isRemote: true },
    ]);
  });
  test("clones to the same destination after a failed clone", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "odt-git-clone-")));
    try {
      const git = createGitCliAdapter({ resolveCommand: () => Effect.succeed("git") });
      const source = join(base, "source");
      const destination = join(base, "checkout");
      const clone = () => Effect.runPromise(git.clone(pathToFileURL(source).href, destination));
      const failure = await clone().catch(String);
      expect(failure).toContain("Git clone failed.");
      expect(failure).not.toContain("source");
      expect(await readdir(base)).toEqual([]);

      await mkdir(source);
      initGitRepository(source, "main");
      expect(await clone()).toBe(destination);
      expect((await readdir(destination)).includes(".git")).toBe(true);
      // Other users of the machine cannot read the checkout. Windows has no POSIX mode.
      if (process.platform !== "win32") expect((await stat(destination)).mode & 0o777).toBe(0o700);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test("keeps the content that a failed clone leaves and reports the clone failure", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "odt-git-clone-")));
    try {
      const destination = join(base, "checkout");
      const git = createGitCliAdapter({
        runner: (directory) =>
          Effect.promise(async () => {
            await writeFile(join(directory, "left"), "kept");
            return { ok: false, stdout: "", stderr: "Permission denied (publickey)." };
          }),
      });
      await expect(
        Effect.runPromise(git.clone("git@git.example:org/demo.git", destination)),
      ).rejects.toThrow(
        `Git clone failed. Check the runner's SSH key or Git credential helper. Inspect ${destination} before trying again.`,
      );
      expect(await readFile(join(destination, "left"), "utf8")).toBe("kept");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test("keeps an existing clone destination and starts no clone", async () => {
    const base = await mkdtemp(join(tmpdir(), "odt-git-clone-"));
    try {
      const git = createGitCliAdapter({ runner: () => Effect.die("unexpected Git command") });
      await mkdir(join(base, "empty"));
      await writeFile(join(base, "file"), "kept");
      await symlink(join(base, "missing"), join(base, "link"), "junction");
      for (const name of ["empty", "file", "link", "absent/child"])
        await expect(
          Effect.runPromise(git.clone("https://git.example/org/demo.git", join(base, name))),
        ).rejects.toThrow("Choose a new folder in a writable directory");
      expect((await readdir(base)).sort()).toEqual(["empty", "file", "link"]);
      expect(await readFile(join(base, "file"), "utf8")).toBe("kept");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test("lists tracked paths of a repository that a link opens", async () => {
    const base = await mkdtemp(join(tmpdir(), "odt-git-tracked-"));
    try {
      await mkdir(join(base, "repo", ".claude"), { recursive: true });
      await symlink(join(base, "repo"), join(base, "link"));
      const real = await realpath(join(base, "repo"));
      const git = createGitCliAdapter({
        runner: createRunner({
          "--literal-pathspecs ls-files -z --full-name -- .mcp.json .claude/[x].md":
            ".claude/[x].md\0",
        }),
      });
      await expect(
        Effect.runPromise(
          git.listTrackedPaths(join(base, "link"), [
            join(real, ".mcp.json"),
            join(real, ".claude", "[x].md"),
          ]),
        ),
      ).resolves.toEqual([join(real, ".claude", "[x].md")]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test("returns current branch and revision", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "branch --show-current": "main\n",
        "rev-parse HEAD": "abc123\n",
      }),
    });
    await expect(Effect.runPromise(git.getCurrentBranch("/repo"))).resolves.toEqual({
      name: "main",
      detached: false,
      revision: "abc123",
    });
  });
  test("lists remotes with resolved URLs", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        remote: "origin\nbackup\n",
        "remote get-url origin": "git@github.com:openai/openducktor.git\n",
        "remote get-url backup": "https://github.com/openai/openducktor.git\n",
      }),
    });
    await expect(Effect.runPromise(git.listRemotes("/repo"))).resolves.toEqual([
      { name: "origin", url: "git@github.com:openai/openducktor.git" },
      { name: "backup", url: "https://github.com/openai/openducktor.git" },
    ]);
  });
  test("lists materialized files and reports Git links as directories", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "ls-files -t -s -co -k --exclude-standard -z -- .":
          "H 100644 abc123 0\tsrc/index.ts\0S 040000 def456 0\tpackages/sparse.ts\0? untracked file.ts\0? nested-repo/\0H 100644 fed321 0\t padded.ts \0H 120000 abc456 0\tbroken-link\0H 160000 abc789 0\tpackages/nested-checkout\0H 100644 def123 0\tsrc/line\nbreak.ts\0",
      }),
    });

    await expect(Effect.runPromise(git.listFiles("/repo"))).resolves.toEqual([
      { kind: "file", path: "src/index.ts" },
      { kind: "file", path: "untracked file.ts" },
      { kind: "directory", path: "nested-repo" },
      { kind: "file", path: " padded.ts " },
      { kind: "file", path: "broken-link" },
      { kind: "directory", path: "packages/nested-checkout" },
      { kind: "file", path: "src/line\nbreak.ts" },
    ]);
  });
  test("preserves a live directory that replaces an indexed file", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "ls-files -t -s -co -k --exclude-standard -z -- .": "K entry/\0H 100644 abc123 0\tentry\0",
      }),
    });

    await expect(Effect.runPromise(git.listFiles("/repo"))).resolves.toEqual([
      { kind: "file", path: "entry", worktreeKind: "directory" },
    ]);
  });
  test("merges overlapping regions across commands without losing collision data", async () => {
    let commands = 0;
    const git = createGitCliAdapter({
      runner: (_dir, args) => {
        commands += 1;
        const stdout = args.includes(":(literal)collision")
          ? "K collision/\0H 100644 abc123 0\tcollision\0? collision/child.txt\0"
          : args.includes(":(literal)collision/child.txt")
            ? "? collision/child.txt\0"
            : "";
        return Effect.succeed({ ok: true, stdout, stderr: "" });
      },
    });
    const regions = [
      "collision",
      ...Array.from({ length: 1_000 }, (_, index) => `absent/${index}-${"a".repeat(90)}.txt`),
      "collision/child.txt",
    ];
    await expect(Effect.runPromise(git.listFileRegions("/repo", regions))).resolves.toEqual([
      { kind: "file", path: "collision", worktreeKind: "directory" },
      { kind: "file", path: "collision/child.txt" },
    ]);
    expect(commands).toBeGreaterThan(1);
  });
  test("fails when tagged file output is malformed", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "ls-files -t -s -co -k --exclude-standard -z -- .": "src/index.ts\0",
      }),
    });

    await expect(Effect.runPromise(git.listFiles("/repo"))).rejects.toThrow(
      "Git returned an invalid tagged file entry",
    );
  });
  test("fails when a staged file entry is malformed", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "ls-files -t -s -co -k --exclude-standard -z -- .": "H src/index.ts\0",
      }),
    });

    await expect(Effect.runPromise(git.listFiles("/repo"))).rejects.toThrow(
      "Git returned an invalid staged file entry",
    );
  });
  test("parses porcelain status rows", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "status --porcelain=v1 -z --untracked-files=all --find-renames": [
          " M src/unstaged.ts",
          "A  src/staged.ts",
          "?? src/new.ts",
          "!! dist/ignored.js",
          "UU src/conflict.ts",
          "AA src/add-add-conflict.ts",
        ].join("\n"),
      }),
    });
    await expect(Effect.runPromise(git.getStatus("/repo"))).resolves.toEqual([
      { path: "src/unstaged.ts", status: "modified", staged: false },
      { path: "src/staged.ts", status: "added", staged: true },
      { path: "src/new.ts", status: "untracked", staged: false },
      { path: "dist/ignored.js", status: "ignored", staged: false },
      { path: "src/conflict.ts", status: "unmerged", staged: true },
      { path: "src/add-add-conflict.ts", status: "unmerged", staged: true },
    ]);
  });
  test("normalizes an untracked embedded repository path", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "status --porcelain=v1 -z --untracked-files=all --find-renames": "?? nested-repo/\0",
      }),
    });

    await expect(Effect.runPromise(git.getStatus("/repo"))).resolves.toEqual([
      { path: "nested-repo", status: "untracked", staged: false },
    ]);
  });
  test("prefers worktree changes in mixed porcelain status rows", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "status --porcelain=v1 -z --untracked-files=all --find-renames":
          "AD src/added.ts\0MD src/modified.ts\0RD src/renamed.ts\0src/original.ts\0TT src/typechanged.ts\0",
      }),
    });

    await expect(Effect.runPromise(git.getStatus("/repo"))).resolves.toEqual([
      { path: "src/added.ts", status: "deleted", staged: false },
      { path: "src/modified.ts", status: "deleted", staged: false },
      {
        path: "src/renamed.ts",
        originalPath: "src/original.ts",
        status: "deleted",
        staged: false,
      },
      { path: "src/typechanged.ts", status: "typechange", staged: false },
    ]);
  });

  test("preserves repository root whitespace while removing the line terminator", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "rev-parse --show-toplevel": " /repo with spaces/ \r\n",
      }),
    });

    await expect(Effect.runPromise(git.getRepositoryRoot(" /repo with spaces/ "))).resolves.toBe(
      " /repo with spaces/ ",
    );
    const posixGit = createGitCliAdapter({
      runner: createRunner({ "rev-parse --show-toplevel": "/repo\n" }),
    });
    await expect(Effect.runPromise(posixGit.getRepositoryRoot("/repo/nested"))).resolves.toBe(
      "/repo",
    );
  });
  test("uses the destination path for NUL-delimited rename status rows", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "status --porcelain=v1 -z --untracked-files=all --find-renames":
          "R  src/new name.ts\0src/old name.ts\0 M src/other.ts\0",
      }),
    });

    await expect(Effect.runPromise(git.getStatus("/repo"))).resolves.toEqual([
      {
        path: "src/new name.ts",
        originalPath: "src/old name.ts",
        status: "renamed",
        staged: true,
      },
      { path: "src/other.ts", status: "modified", staged: false },
    ]);
  });
  test("consumes original paths for unstaged NUL-delimited rename rows", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "status --porcelain=v1 -z --untracked-files=all --find-renames":
          " R src/new.ts\0src/old.ts\0 M src/other.ts\0",
      }),
    });

    await expect(Effect.runPromise(git.getStatus("/repo"))).resolves.toEqual([
      {
        path: "src/new.ts",
        originalPath: "src/old.ts",
        status: "renamed",
        staged: false,
      },
      { path: "src/other.ts", status: "modified", staged: false },
    ]);
  });
  test("lists changed destination paths without loading patch content", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "merge-base --end-of-options origin/main HEAD": "base123\n",
        "diff --name-status -z --end-of-options base123":
          "M\0src/modified.ts\0R084\0src/old.ts\0src/new.ts\0",
      }),
    });

    await expect(Effect.runPromise(git.listChangedFiles("/repo", "origin/main"))).resolves.toEqual([
      { path: "src/modified.ts", status: "modified" },
      { path: "src/new.ts", originalPath: "src/old.ts", status: "renamed" },
    ]);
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
    const git = createGitCliAdapter({
      runner: createRunner({
        "diff --numstat -z --end-of-options HEAD": "2\t0\tsrc/b.ts\x001\t0\tsrc/a.ts\x00",
        "diff --src-prefix=a/ --dst-prefix=b/ --end-of-options HEAD": fullDiff,
        "status --porcelain=v1 -z --untracked-files=all --find-renames": "",
      }),
    });
    await expect(Effect.runPromise(git.getDiff("/repo"))).resolves.toEqual([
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
  test("builds target-scoped worktree status from the branch diff base", async () => {
    const fullDiff = [
      "diff --git a/src/main.ts b/src/main.ts",
      "index 123..456 100644",
      "--- a/src/main.ts",
      "+++ b/src/main.ts",
      "@@ -1 +1,2 @@",
      " old",
      "+new",
      "+line",
      "",
    ].join("\n");
    const git = createGitCliAdapter({
      runner: createRunner({
        "branch --show-current": "feature/electron\n",
        "rev-parse HEAD": "abc123\n",
        "for-each-ref --format=%(refname) refs/remotes": "",
        "status --porcelain=v1 -z --untracked-files=all --find-renames": " M src/main.ts\n",
        "merge-base --end-of-options origin/main HEAD": "base123\n",
        "diff --numstat -z --end-of-options base123": "2\t0\tsrc/main.ts\x00",
        "diff --src-prefix=a/ --dst-prefix=b/ --end-of-options base123": fullDiff,
        "rev-list --count --left-right --end-of-options origin/main...HEAD": "1 2\n",
      }),
    });
    await expect(
      Effect.runPromise(git.getWorktreeStatusData("/repo", "origin/main", "target")),
    ).resolves.toEqual(
      expect.objectContaining({
        currentBranch: { name: "feature/electron", detached: false, revision: "abc123" },
        fileStatuses: [{ path: "src/main.ts", status: "modified", staged: false }],
        fileDiffs: [
          {
            file: "src/main.ts",
            type: "modified",
            additions: 2,
            deletions: 0,
            diff: expect.stringContaining("@@ -1 +1,2 @@"),
          },
        ],
        targetAheadBehind: { ahead: 2, behind: 1 },
        upstreamAheadBehind: { outcome: "untracked", ahead: 0 },
      }),
    );
  });
  test("builds a worktree summary with counts and omits diff and conflict fields", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "branch --show-current": "feature/summary\n",
        "rev-parse HEAD": "abc123\n",
        "status --porcelain=v1 -z --untracked-files=all --find-renames":
          "M  staged.ts\0 M unstaged.ts\0",
        "rev-list --count --left-right --end-of-options origin/main...HEAD": "1 2\n",
        "rev-list --count abc123 --not --remotes": "3\n",
      }),
    });
    const summary = await Effect.runPromise(
      git.getWorktreeStatusSummaryData("/repo", "origin/main", "target"),
    );
    expect(summary).toEqual({
      currentBranch: { name: "feature/summary", detached: false, revision: "abc123" },
      fileStatuses: [
        { path: "staged.ts", status: "modified", staged: true },
        { path: "unstaged.ts", status: "modified", staged: false },
      ],
      fileStatusCounts: { total: 2, staged: 1, unstaged: 1 },
      targetAheadBehind: { ahead: 2, behind: 1 },
      upstreamAheadBehind: { outcome: "untracked", ahead: 3 },
    });
  });
  test.each(["full", "summary"] as const)(
    "%s worktree status rejects an empty target before Git reads",
    async (statusKind) => {
      const calls: string[] = [];
      const git = createGitCliAdapter({
        runner: (_directory, args) => {
          calls.push(args.join(" "));
          return Effect.succeed({ ok: false, stdout: "", stderr: "unexpected Git read" });
        },
      });
      const result =
        statusKind === "full"
          ? Effect.runPromise(git.getWorktreeStatusData("/repo", "", "target"))
          : Effect.runPromise(git.getWorktreeStatusSummaryData("/repo", "", "target"));
      await expect(result).rejects.toThrow("target branch");
      expect(calls).toEqual([]);
    },
  );
  test("reports a diff failure before reading ahead and behind counts", async () => {
    const calls: string[] = [];
    const outputs = createRunner({
      "branch --show-current": "feature/errors\n",
      "rev-parse HEAD": "abc123\n",
      "merge-base --end-of-options origin/main HEAD": "base123\n",
    });
    const git = createGitCliAdapter({
      runner: (directory, args) => {
        calls.push(args.join(" "));
        if (args[0] === "diff" || args[0] === "rev-list") {
          return Effect.succeed({ ok: false, stdout: "", stderr: `${args[0]} failed` });
        }
        return outputs(directory, args);
      },
    });
    await expect(
      Effect.runPromise(git.getWorktreeStatusData("/repo", "origin/main", "target")),
    ).rejects.toThrow("diff failed");
    expect(calls.some((command) => command.startsWith("rev-list "))).toBe(false);
  });
  test("returns commit counts ahead and behind a target branch", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "rev-list --count --left-right --end-of-options origin/main...HEAD": "2\t3\n",
      }),
    });
    await expect(
      Effect.runPromise(git.commitsAheadBehind("/repo", "origin/main")),
    ).resolves.toEqual({
      ahead: 3,
      behind: 2,
    });
  });
  test("checks branch ancestry with merge-base", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        const isMerged =
          command === "merge-base --is-ancestor --end-of-options feature/merged main";
        return Effect.succeed({
          ok: isMerged,
          stdout: "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(git.isAncestor("/repo", "feature/merged", "main")),
    ).resolves.toBe(true);
    await expect(
      Effect.runPromise(git.isAncestor("/repo", "feature/unmerged", "main")),
    ).resolves.toBe(false);
    expect(calls).toEqual([
      "merge-base --is-ancestor --end-of-options feature/merged main",
      "merge-base --is-ancestor --end-of-options feature/unmerged main",
    ]);
  });
  test("finds no lost commit for a branch that does not exist", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        calls.push(args.join(" "));
        return Effect.succeed({ ok: false, stdout: "", stderr: "" });
      },
    });

    expect(
      await Effect.runPromise(git.isBranchIncluded("/repo", "feature/gone", "a".repeat(40))),
    ).toBe(true);
    expect(calls).toEqual(["rev-parse --verify --quiet refs/heads/feature/gone"]);
  });
  test("suggests the oldest branch commit message for squash merges", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "rev-list --reverse --end-of-options origin/main..feature/electron": "abc123\ndef456\n",
        "show -s --format=%B abc123": "Ship Electron host\n\nDetails\n",
      }),
    });
    await expect(
      Effect.runPromise(
        git.suggestedSquashCommitMessage("/repo", "feature/electron", "origin/main"),
      ),
    ).resolves.toBe("Ship Electron host\n\nDetails");
  });
  test("switches to an existing branch and returns the new current branch", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "switch --end-of-options feature/electron": "",
              "branch --show-current": "feature/electron\n",
              "rev-parse HEAD": "def456\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(git.switchBranch("/repo", " feature/electron ", false)),
    ).resolves.toEqual({
      name: "feature/electron",
      detached: false,
      revision: "def456",
    });
    expect(calls).toEqual([
      "switch --end-of-options feature/electron",
      "branch --show-current",
      "rev-parse HEAD",
    ]);
  });
  test("creates and switches to a new branch", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "switch -c feature/new": "",
              "branch --show-current": "feature/new\n",
              "rev-parse HEAD": "abc123\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(git.switchBranch("/repo", "feature/new", true)),
    ).resolves.toEqual({
      name: "feature/new",
      detached: false,
      revision: "abc123",
    });
    expect(calls).toEqual(["switch -c feature/new", "branch --show-current", "rev-parse HEAD"]);
  });
  test("creates worktrees for new and existing branches", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        calls.push(args.join(" "));
        return Effect.succeed({ ok: true, stdout: "", stderr: "" });
      },
    });
    await expect(
      Effect.runPromise(git.createWorktree("/repo", "/worktrees/new", " feature/new ", true)),
    ).resolves.toBeUndefined();
    await expect(
      Effect.runPromise(
        git.createWorktree("/repo", "/worktrees/existing", "feature/existing", false),
      ),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([
      "worktree add -b feature/new --end-of-options /worktrees/new",
      "worktree add --end-of-options /worktrees/existing feature/existing",
    ]);
  });
  test("removes worktrees and deletes local branches with end-of-options", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        calls.push(args.join(" "));
        return Effect.succeed({ ok: true, stdout: "", stderr: "" });
      },
    });
    await expect(
      Effect.runPromise(git.removeWorktree("/repo", "/worktrees/task", true)),
    ).resolves.toBeUndefined();
    await expect(
      Effect.runPromise(git.deleteLocalBranch("/repo", "feature/task", true)),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([
      "worktree remove --force --end-of-options /worktrees/task",
      "branch -D --end-of-options feature/task",
    ]);
  });
  test.each([
    { before: "", changed: false },
    { before: " M app.ts\0", changed: true },
    { before: "?? note.txt\0", after: "", changed: true },
    { before: "?? nested/\0", after: "?? nested/\0", changed: false },
  ])(
    "restores a whole worktree and reports actual changes: %j",
    async ({ before, after, changed }) => {
      const calls: string[][] = [];
      const git = createGitCliAdapter({
        runner: (_workingDirectory, args) => {
          calls.push(args);
          const cleaned = calls.some(([name]) => name === "clean");
          return Effect.succeed({
            ok: true,
            stdout:
              {
                "rev-parse": "abc123\n",
                status: cleaned ? (after ?? "") : before,
              }[args[0] ?? ""] ?? "",
            stderr: "",
          });
        },
      });

      await expect(
        Effect.runPromise(git.restoreWorktreeToReference("/worktree", "origin/main")),
      ).resolves.toBe(changed);
      expect(calls.filter(([name]) => name === "reset" || name === "clean")).toEqual([
        ["reset", "--hard", "abc123"],
        ["clean", "-d", "-f"],
      ]);
    },
  );
  test("reports partial progress when whole-worktree cleanup fails", async () => {
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) =>
        Effect.succeed({
          ok: args[0] !== "clean",
          stdout: args.at(-1) === "HEAD" ? "previous\n" : args[0] === "rev-parse" ? "abc123\n" : "",
          stderr: args[0] === "clean" ? "permission denied" : "",
        }),
    });

    await expect(
      Effect.runPromise(git.restoreWorktreeToReference("/worktree", "main")),
    ).rejects.toThrow(
      "Restored tracked content to main. Could not finish removing untracked files",
    );
  });
  test("checks registered worktree paths using canonical comparison semantics", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "worktree list --porcelain -z": [
          "worktree /repo\0HEAD abc\0branch refs/heads/main\0\0",
          "worktree /worktrees/task\0HEAD def\0branch refs/heads/task\0\0",
          "worktree C:/Users/dev/worktrees/task\0HEAD ghi\0branch refs/heads/windows-task\0\0",
          "worktree //nas/dev/task\0HEAD jkl\0branch refs/heads/unc-task\0\0",
          "worktree /worktrees/a/b\0HEAD mno\0branch refs/heads/posix-task\0\0",
        ].join(""),
      }),
    });

    await expect(
      Effect.runPromise(git.isRegisteredWorktree("/repo", "/worktrees/task")),
    ).resolves.toBe(true);
    if (process.platform === "win32") {
      await expect(
        Effect.runPromise(
          git.isRegisteredWorktree(
            String.raw`C:\Users\dev\repo`,
            String.raw`C:\Users\dev\worktrees\task`,
          ),
        ),
      ).resolves.toBe(true);
      await expect(
        Effect.runPromise(
          git.isRegisteredWorktree(String.raw`\\NAS\Dev\Repo`, String.raw`\\NAS\Dev\Task`),
        ),
      ).resolves.toBe(true);
    } else {
      await expect(
        Effect.runPromise(git.isRegisteredWorktree("/repo", String.raw`/worktrees/a\b`)),
      ).resolves.toBe(false);
    }
    await expect(
      Effect.runPromise(git.isRegisteredWorktree("/repo", "/worktrees/missing")),
    ).resolves.toBe(false);
  });
  test("resolves the current branch upstream remote and compare target remote once each", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "branch --show-current": "feature/electron\n",
              "rev-parse HEAD": "abc123\n",
              remote: "origin\nbackup\n",
              "config --get branch.feature/electron.remote": "origin\n",
              "config --get branch.feature/electron.merge": "refs/heads/feature/electron\n",
              "for-each-ref --format=%(upstream) refs/heads/feature/electron":
                "refs/remotes/origin/feature/electron\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(git.resolveFetchRemotes("/repo", "backup/main")),
    ).resolves.toEqual(["origin", "backup"]);
    expect(calls.some((call) => call.startsWith("fetch"))).toBe(false);
  });
  test("resolves no remote when none applies", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "branch --show-current": "feature/local\n",
        "rev-parse HEAD": "abc123\n",
        remote: "",
        "config --get branch.feature/local.remote": "",
        "for-each-ref --format=%(refname) refs/remotes": "",
      }),
    });
    await expect(Effect.runPromise(git.resolveFetchRemotes("/repo", "main"))).resolves.toEqual([]);
  });
  test("pulls upstream commits with a fast-forward merge after fetching the configured upstream", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "branch --show-current": "feature/electron\n",
              "rev-parse HEAD":
                calls.filter((call) => call === "rev-parse HEAD").length <= 2
                  ? "before\n"
                  : "after\n",
              "config --get branch.feature/electron.remote": "origin\n",
              "config --get branch.feature/electron.merge": "refs/heads/feature/electron\n",
              "for-each-ref --format=%(upstream) refs/heads/feature/electron":
                "refs/remotes/origin/feature/electron\n",
              "status --porcelain=v1 -z --untracked-files=all --find-renames": "",
              "fetch --prune -- origin +refs/heads/feature/electron:refs/remotes/origin/feature/electron":
                "Fetched origin\n",
              "rev-list --count --left-right --end-of-options refs/remotes/origin/feature/electron...HEAD":
                "2 0\n",
              "merge --ff-only refs/remotes/origin/feature/electron": "Fast-forward\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(Effect.runPromise(git.pullBranch("/repo"))).resolves.toEqual({
      outcome: "pulled",
      output: "Fast-forward",
    });
    expect(calls).toContain(
      "fetch --prune -- origin +refs/heads/feature/electron:refs/remotes/origin/feature/electron",
    );
    expect(calls).toContain("merge --ff-only refs/remotes/origin/feature/electron");
  });
  test("reports pull conflicts from a failed rebase", async () => {
    let rebaseFailed = false;
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        if (command === "rebase --no-fork-point refs/remotes/origin/main") {
          rebaseFailed = true;
          return Effect.succeed({
            ok: false,
            stdout: "",
            stderr: "CONFLICT (content): Merge conflict in src/main.ts\n",
          });
        }
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "branch --show-current": "feature/electron\n",
              "rev-parse HEAD": "before\n",
              "config --get branch.feature/electron.remote": "origin\n",
              "config --get branch.feature/electron.merge": "refs/heads/main\n",
              "for-each-ref --format=%(upstream) refs/heads/feature/electron":
                "refs/remotes/origin/main\n",
              "status --porcelain=v1 -z --untracked-files=all --find-renames": rebaseFailed
                ? "UU src/main.ts\n"
                : "",
              "fetch --prune -- origin +refs/heads/main:refs/remotes/origin/main":
                "Fetched origin\n",
              "rev-list --count --left-right --end-of-options refs/remotes/origin/main...HEAD":
                "1 2\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(Effect.runPromise(git.pullBranch("/repo"))).resolves.toEqual({
      outcome: "conflicts",
      conflictedFiles: ["src/main.ts"],
      output: "CONFLICT (content): Merge conflict in src/main.ts",
    });
  });
  test("commits all staged and unstaged changes", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "add -A": "",
              "diff --cached --name-only": "src/main.ts\n",
              "commit -m Ship Electron host": "[feature abc123] Ship Electron host\n",
              "rev-parse HEAD": "abc123\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(git.commitAll("/repo", "  Ship Electron host  ")),
    ).resolves.toEqual({
      outcome: "committed",
      commitHash: "abc123",
      output: "[feature abc123] Ship Electron host",
    });
    expect(calls).toEqual([
      "status --porcelain=v1 -z --untracked-files=all --find-renames",
      "add -A",
      "diff --cached --name-only",
      "commit -m Ship Electron host",
      "rev-parse HEAD",
    ]);
  });
  test("returns no_changes when commit all has nothing staged after add", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "add -A": "",
        "diff --cached --name-only": "\n",
      }),
    });
    await expect(Effect.runPromise(git.commitAll("/repo", "No changes"))).resolves.toEqual({
      outcome: "no_changes",
      output: "No staged changes to commit",
    });
  });
  test("pushes a branch and syncs the remote tracking ref", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "push --porcelain -u --force-with-lease -- origin feature/electron":
                "To github.com:openai/openducktor.git\n",
              "rev-parse refs/heads/feature/electron": "abc123\n",
              "update-ref refs/remotes/origin/feature/electron abc123": "",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(
        git.pushBranch("/repo", " feature/electron ", {
          remote: " origin ",
          setUpstream: true,
          forceWithLease: true,
        }),
      ),
    ).resolves.toEqual({
      outcome: "pushed",
      remote: "origin",
      branch: "feature/electron",
      output: "To github.com:openai/openducktor.git",
    });
    expect(calls).toEqual([
      "push --porcelain -u --force-with-lease -- origin feature/electron",
      "rev-parse refs/heads/feature/electron",
      "update-ref refs/remotes/origin/feature/electron abc123",
    ]);
  });
  test("returns a typed non-fast-forward push rejection", async () => {
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        if (args.join(" ") === "push --porcelain -- origin feature/electron") {
          return Effect.succeed({
            ok: false,
            stdout: "",
            stderr: "! [rejected] feature/electron -> feature/electron (non-fast-forward)\n",
          });
        }
        return Effect.succeed({ ok: true, stdout: "", stderr: "" });
      },
    });
    await expect(Effect.runPromise(git.pushBranch("/repo", "feature/electron"))).resolves.toEqual({
      outcome: "rejected_non_fast_forward",
      remote: "origin",
      branch: "feature/electron",
      output: "! [rejected] feature/electron -> feature/electron (non-fast-forward)",
    });
  });
  test("rebases a clean branch onto a target branch", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        if (command === "merge-base --is-ancestor origin/main HEAD") {
          return Effect.succeed({ ok: false, stdout: "", stderr: "" });
        }
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "branch --show-current": "feature/electron\n",
              "rev-parse HEAD": "abc123\n",
              "status --porcelain=v1 -z --untracked-files=all --find-renames": "",
              "merge-base --is-ancestor origin/main HEAD": "",
              "rebase --end-of-options origin/main": "Successfully rebased\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(Effect.runPromise(git.rebaseBranch("/repo", " origin/main "))).resolves.toEqual({
      outcome: "rebased",
      output: "Successfully rebased",
    });
    expect(calls).toEqual([
      "branch --show-current",
      "rev-parse HEAD",
      "status --porcelain=v1 -z --untracked-files=all --find-renames",
      "merge-base --is-ancestor origin/main HEAD",
      "rebase --end-of-options origin/main",
    ]);
  });
  test("returns up_to_date when the branch already contains target history", async () => {
    const git = createGitCliAdapter({
      runner: createRunner({
        "branch --show-current": "feature/electron\n",
        "rev-parse HEAD": "abc123\n",
        "status --porcelain=v1 -z --untracked-files=all --find-renames": "",
        "merge-base --is-ancestor origin/main HEAD": "",
      }),
    });
    await expect(Effect.runPromise(git.rebaseBranch("/repo", "origin/main"))).resolves.toEqual({
      outcome: "up_to_date",
      output: "Branch already contains target history",
    });
  });
  test("mergeBranch checks out a local target for remote target refs and merges", async () => {
    const calls: string[] = [];
    let revParseCount = 0;
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        if (command === "rev-parse HEAD") {
          revParseCount += 1;
          return Effect.succeed({
            ok: true,
            stdout: revParseCount === 3 ? "after\n" : "before\n",
            stderr: "",
          });
        }
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "for-each-ref --format=%(if)%(HEAD)%(then)1%(else)0%(end)%00%(refname:short)%00%(refname)%00%(worktreepath)%00%(symref)%00 refs/heads refs/remotes":
                "1\0main\0refs/heads/main\0/repo\0\n0\0origin/main\0refs/remotes/origin/main\0\0\n0\0odt/task-1\0refs/heads/odt/task-1\0\0\n",
              "status --porcelain=v1 -z --untracked-files=all --find-renames": "",
              "switch --end-of-options main": "",
              "branch --show-current": "main\n",
              "merge --no-ff --end-of-options odt/task-1": "Merge made by recursive.\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(
        git.mergeBranch("/repo", {
          sourceBranch: "odt/task-1",
          targetBranch: "origin/main",
          method: "merge_commit",
        }),
      ),
    ).resolves.toEqual({
      outcome: "merged",
      output: "Merge made by recursive.",
    });
    expect(calls).toEqual([
      "for-each-ref --format=%(if)%(HEAD)%(then)1%(else)0%(end)%00%(refname:short)%00%(refname)%00%(worktreepath)%00%(symref)%00 refs/heads refs/remotes",
      "status --porcelain=v1 -z --untracked-files=all --find-renames",
      "switch --end-of-options main",
      "branch --show-current",
      "rev-parse HEAD",
      "rev-parse HEAD",
      "merge --no-ff --end-of-options odt/task-1",
      "rev-parse HEAD",
    ]);
  });
  test("mergeBranch returns conflicts from merge status entries", async () => {
    let mergeFailed = false;
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        if (command === "merge --squash --end-of-options odt/task-1") {
          mergeFailed = true;
          return Effect.succeed({
            ok: false,
            stdout: "",
            stderr: "CONFLICT (content): Merge conflict in src/main.ts\n",
          });
        }
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "for-each-ref --format=%(if)%(HEAD)%(then)1%(else)0%(end)%00%(refname:short)%00%(refname)%00%(worktreepath)%00%(symref)%00 refs/heads refs/remotes":
                "1\0main\0refs/heads/main\0/repo\0\n0\0odt/task-1\0refs/heads/odt/task-1\0\0\n",
              "status --porcelain=v1 -z --untracked-files=all --find-renames": mergeFailed
                ? "UU src/main.ts\n"
                : "",
              "switch --end-of-options main": "",
              "branch --show-current": "main\n",
              "rev-parse HEAD": "before\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(
      Effect.runPromise(
        git.mergeBranch("/repo", {
          sourceBranch: "odt/task-1",
          targetBranch: "main",
          method: "squash",
          squashCommitMessage: "Task 1",
        }),
      ),
    ).resolves.toEqual({
      outcome: "conflicts",
      conflictedFiles: ["src/main.ts"],
      output: "CONFLICT (content): Merge conflict in src/main.ts",
    });
  });
  test("returns rebase conflicts from unmerged status entries", async () => {
    let rebaseFailed = false;
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        if (command === "merge-base --is-ancestor origin/main HEAD") {
          return Effect.succeed({ ok: false, stdout: "", stderr: "" });
        }
        if (command === "rebase --end-of-options origin/main") {
          rebaseFailed = true;
          return Effect.succeed({
            ok: false,
            stdout: "",
            stderr: "CONFLICT (content): Merge conflict in src/main.ts\n",
          });
        }
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "branch --show-current": "feature/electron\n",
              "rev-parse HEAD": "abc123\n",
              "status --porcelain=v1 -z --untracked-files=all --find-renames": rebaseFailed
                ? "AA src/main.ts\n"
                : "",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(Effect.runPromise(git.rebaseBranch("/repo", "origin/main"))).resolves.toEqual({
      outcome: "conflicts",
      conflictedFiles: ["src/main.ts"],
      output: "CONFLICT (content): Merge conflict in src/main.ts",
    });
  });
  test("aborts rebase and conflict operations with the operation-specific git command", async () => {
    const calls: string[] = [];
    const git = createGitCliAdapter({
      runner: (_workingDirectory, args) => {
        const command = args.join(" ");
        calls.push(command);
        return Effect.succeed({
          ok: true,
          stdout:
            {
              "rebase --abort": "rebase aborted\n",
              "merge --abort": "merge aborted\n",
              "reset --hard HEAD": "HEAD is now at abc123 feature\n",
            }[command] ?? "",
          stderr: "",
        });
      },
    });
    await expect(Effect.runPromise(git.rebaseAbort("/repo"))).resolves.toEqual({
      outcome: "aborted",
      output: "rebase aborted",
    });
    await expect(
      Effect.runPromise(git.abortConflict("/repo", "direct_merge_merge_commit")),
    ).resolves.toEqual({
      output: "merge aborted",
    });
    await expect(
      Effect.runPromise(git.abortConflict("/repo", "direct_merge_squash")),
    ).resolves.toEqual({
      output: "HEAD is now at abc123 feature",
    });
    await expect(Effect.runPromise(git.abortConflict("/repo", "pull_rebase"))).resolves.toEqual({
      output: "rebase aborted",
    });
    expect(calls).toEqual([
      "rebase --abort",
      "merge --abort",
      "reset --hard HEAD",
      "rebase --abort",
    ]);
  });
});
