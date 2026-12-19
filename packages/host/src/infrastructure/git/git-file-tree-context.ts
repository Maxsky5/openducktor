import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import type { WorkspaceFileTreeContext } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import { type GitCommandRunner, runGit, runGitAllowFailure } from "./git-command-runner";

const enoentErrorSchema = z.object({ code: z.literal("ENOENT") });
const isEnoent = (cause: unknown): boolean => enoentErrorSchema.safeParse(cause).success;

export const readFileTreeContext = (
  runner: GitCommandRunner,
  rootPath: string,
  targetBranch?: string,
) =>
  Effect.gen(function* () {
    const [repoInfo, targetRevision, sparseConfig] = yield* Effect.all(
      [
        readRepoPathsAndBranch(runner, rootPath),
        targetBranch
          ? runGit(runner, rootPath, [
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${targetBranch}^{commit}`,
            ]).pipe(Effect.map((output) => output.trim()))
          : Effect.succeed(null),
        readSparseSettings(runner, rootPath),
      ],
      { concurrency: "unbounded" },
    );
    const [gitDirectory, sparse, indexVersion] = yield* Effect.all(
      [
        Effect.tryPromise({
          try: () => realpath(repoInfo.gitDir),
          catch: (cause) => toHostOperationError(cause, "git.fileTreeContext"),
        }),
        readSparseRulesFile(repoInfo.sparsePath),
        readIndexVersionFile(repoInfo.indexPath),
      ],
      { concurrency: "unbounded" },
    );
    return {
      rootPath,
      gitDirectory,
      branch: repoInfo.branchName ?? null,
      head: repoInfo.headRevision ?? null,
      targetBranch: targetBranch ?? null,
      targetRevision,
      indexVersion,
      sparsePolicy: createHash("sha256")
        .update(JSON.stringify([sparseConfig.enabled, sparseConfig.cone, sparse]))
        .digest("hex"),
    } satisfies WorkspaceFileTreeContext;
  });

const splitNonEmptyLines = (output: string): string[] =>
  output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

const readRepoPathsAndBranch = (runner: GitCommandRunner, root: string) =>
  Effect.gen(function* () {
    const combined = yield* runGitAllowFailure(runner, root, [
      "rev-parse",
      "--path-format=absolute",
      "--absolute-git-dir",
      "--git-path",
      "index",
      "--git-path",
      "info/sparse-checkout",
      "HEAD",
      "--symbolic-full-name",
      "HEAD",
    ]);
    if (combined.ok) {
      const lines = splitNonEmptyLines(combined.stdout);
      const [gitDir, indexPath, sparsePath, headRevision, symbolic] = lines;
      if (gitDir && indexPath && sparsePath && headRevision) {
        const branchName = symbolic?.startsWith("refs/heads/")
          ? symbolic.slice("refs/heads/".length)
          : undefined;
        return { gitDir, indexPath, sparsePath, branchName, headRevision };
      }
    }
    // Unborn repository (no commits yet): resolve git paths and unborn branch name separately.
    const [pathsOutput, branchOutput] = yield* Effect.all(
      [
        runGit(runner, root, [
          "rev-parse",
          "--path-format=absolute",
          "--absolute-git-dir",
          "--git-path",
          "index",
          "--git-path",
          "info/sparse-checkout",
        ]),
        runGit(runner, root, ["branch", "--show-current"]),
      ],
      { concurrency: "unbounded" },
    );
    const [gitDir, indexPath, sparsePath] = splitNonEmptyLines(pathsOutput);
    if (!gitDir || !indexPath || !sparsePath) {
      return yield* new HostOperationError({
        operation: "git.fileTreeContext",
        message: "Git rev-parse did not return repository paths.",
      });
    }
    const branchName = splitNonEmptyLines(branchOutput)[0];
    return { gitDir, indexPath, sparsePath, branchName, headRevision: undefined };
  });

const readIndexVersionFile = (indexPath: string) =>
  Effect.tryPromise({
    try: async () => {
      try {
        const version = await stat(indexPath, { bigint: true });
        return [version.ino, version.size, version.mtimeNs, version.ctimeNs].join(":");
      } catch (cause) {
        // A new repository has no index until its first staged file.
        if (isEnoent(cause)) return null;
        throw cause;
      }
    },
    catch: (cause) => toHostOperationError(cause, "git.readIndexVersion"),
  });

const readSparseSettings = (runner: GitCommandRunner, root: string) =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, root, [
      "config",
      "--null",
      "--get-regexp",
      "^core\\.sparsecheckout(cone)?$",
    ]);
    if (!result.ok && result.exitCode !== 1) {
      return yield* new HostOperationError({
        operation: "git.fileTreeContext",
        message: result.stderr,
      });
    }
    let enabled = "";
    let cone = "";
    if (result.ok && result.stdout.length > 0) {
      for (const entry of result.stdout.split("\0")) {
        if (entry.length === 0) continue;
        const newline = entry.indexOf("\n");
        const key = (newline === -1 ? entry : entry.slice(0, newline)).toLowerCase();
        const value = newline === -1 ? "" : entry.slice(newline + 1).trim();
        if (key === "core.sparsecheckout") enabled = value;
        else if (key === "core.sparsecheckoutcone") cone = value;
      }
    }
    return { enabled, cone };
  });

const readSparseRulesFile = (sparsePath: string) =>
  Effect.tryPromise({
    try: async () => {
      try {
        return await readFile(sparsePath, "utf8");
      } catch (cause) {
        if (isEnoent(cause)) return "";
        throw cause;
      }
    },
    catch: (cause) => toHostOperationError(cause, "git.readSparsePolicy"),
  });
