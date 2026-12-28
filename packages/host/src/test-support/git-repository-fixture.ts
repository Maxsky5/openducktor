import { execFileSync } from "node:child_process";

// Resolve Apple's shim once so each fixture command starts Git directly.
export const gitFixtureCommand =
  process.platform === "darwin" && Bun.which("git") === "/usr/bin/git"
    ? execFileSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8" }).trimEnd()
    : "git";

// Git hooks and `git rebase --exec` set variables such as GIT_DIR. They would send fixture
// commands, and the Git adapter under test, to the outer repository.
const repositoryLocalVariables = execFileSync(
  gitFixtureCommand,
  ["rev-parse", "--local-env-vars"],
  {
    encoding: "utf8",
  },
)
  .split("\n")
  .filter((name) => name.length > 0);

export const gitFixtureEnv: NodeJS.ProcessEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !repositoryLocalVariables.includes(name)),
);

/** Runs one Git command with a fixture identity and returns its trimmed output. */
export const runFixtureGit = (cwd: string, ...args: string[]): string =>
  execFileSync(
    gitFixtureCommand,
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", env: gitFixtureEnv, stdio: ["ignore", "pipe", "pipe"] },
  ).trim();

export const initGitRepository = (path: string, initialBranch?: string): void => {
  runFixtureGit(path, "init", "-q", ...(initialBranch ? ["-b", initialBranch] : []));
  runFixtureGit(path, "commit", "-q", "--allow-empty", "-m", "init");
};

export const addGitWorktree = (repoPath: string, worktreePath: string, branch: string): void => {
  runFixtureGit(repoPath, "worktree", "add", "-q", "-b", branch, worktreePath);
};
