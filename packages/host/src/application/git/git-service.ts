import { readRepoSettingsOf, requireShared } from "../workspaces/shared-repo-settings-reads";
import {
  commitsAheadBehindSchema,
  gitFileDiffSchema,
  fileStatusSchema,
  gitBranchSchema,
  gitCommitAllResultSchema,
  gitConflictAbortResultSchema,
  gitCurrentBranchSchema,
  type GitFetchRemoteResult,
  gitPullBranchResultSchema,
  gitPushBranchResultSchema,
  gitRebaseAbortResultSchema,
  gitRebaseBranchResultSchema,
  gitWorktreeStatusSchema,
  gitWorktreeSummarySchema,
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { GitPort } from "../../ports/git-port";
import {
  type CreateGitServiceInput,
  cleanupFailedCreatedWorktree,
  findRepoConfigByPath,
  requireRepositoryFiles,
  normalizeCreateGitServiceInput,
  requireRemoteFetch,
  requireSettingsConfig,
  requireWorktreeFiles,
  resolveGitWorkingDirectory,
  validateWorktreePathSegments,
} from "./git-service-inputs";
import type { GitService } from "./git-service-types";
import { createGitLocalChangeMethods, requireCheckout } from "./git-local-change-service";
import {
  createWorktreeSnapshot,
  hashWorktreeDiffPayload,
  hashWorktreeStatusPayload,
} from "./git-worktree-snapshot";
import { removeWorktreeAndFilesystemPath } from "./worktree-removal";

export type { CreateGitServiceInput } from "./git-service-inputs";
export type { GitService } from "./git-service-types";

export const createGitService = (input: GitPort | CreateGitServiceInput): GitService => {
  const { gitPort, settingsConfig, worktreeFiles, repositoryFiles, remoteFetch } =
    normalizeCreateGitServiceInput(input);
  return {
    ...createGitLocalChangeMethods(gitPort),
    canonicalizePath(input) {
      return gitPort.canonicalizePath(input.workingDir ?? input.repoPath);
    },
    getBranches(input) {
      return Effect.gen(function* () {
        const { repoPath } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, undefined);
        const branches = yield* gitPort.listBranches(workingDirectory);
        return yield* Effect.try({
          try: () => branches.map((branch) => gitBranchSchema.parse(branch)),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    getCurrentBranch(input) {
      return Effect.gen(function* () {
        const { repoPath, workingDir, readContext } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(
          gitPort,
          repoPath,
          workingDir,
          readContext,
        );
        const currentBranch = yield* gitPort.getCurrentBranch(workingDirectory);
        return yield* Effect.try({
          try: () => gitCurrentBranchSchema.parse(currentBranch),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    getComparisonTarget(input) {
      return Effect.gen(function* () {
        const workingDirectory = yield* resolveGitWorkingDirectory(
          gitPort,
          input.repoPath,
          input.workingDir,
          input.readContext,
        );
        const currentBranch = yield* gitPort.getCurrentBranch(workingDirectory);
        const reference =
          input.target.branch === "@{upstream}"
            ? yield* gitPort.getTrackedUpstreamReference(workingDirectory)
            : input.target.remote
              ? `refs/remotes/${input.target.remote}/${input.target.branch}`
              : `refs/heads/${input.target.branch}`;
        // A rebase keeps the upstream of the branch that it rewrites. Another detached HEAD has none.
        if (!reference) {
          return {
            kind: "unavailable" as const,
            reason:
              currentBranch.detached || !currentBranch.name
                ? "Branch comparison is unavailable on a detached HEAD."
                : `Branch ${currentBranch.name} has no tracked upstream. Choose a comparison branch or set an upstream.`,
          };
        }
        if (!(yield* gitPort.referenceExists(workingDirectory, reference))) {
          return {
            kind: "unavailable" as const,
            reason: `Comparison branch ${reference} is unavailable. Fetch its remote or choose an available branch.`,
          };
        }
        return { kind: "available" as const, reference };
      });
    },
    getStatus(input) {
      return Effect.gen(function* () {
        const { repoPath, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const statuses = yield* gitPort.getStatus(workingDirectory);
        return yield* Effect.try({
          try: () => statuses.map((status) => fileStatusSchema.parse(status)),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    getDiff(input) {
      return Effect.gen(function* () {
        const { repoPath, targetBranch, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const diffs = yield* gitPort.getDiff(workingDirectory, targetBranch);
        return yield* Effect.try({
          try: () => diffs.map((diff) => gitFileDiffSchema.parse(diff)),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    getWorktreeStatus(input) {
      return Effect.gen(function* () {
        const { repoPath, targetBranch, diffScope, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(
          gitPort,
          repoPath,
          workingDir,
          input.readContext,
        );
        const statusData = yield* gitPort.getWorktreeStatusData(
          workingDirectory,
          targetBranch,
          diffScope,
          input.readContext,
        );
        const observedAtMs = yield* Clock.currentTimeMillis;
        const snapshot = createWorktreeSnapshot(
          workingDirectory,
          targetBranch,
          diffScope,
          hashWorktreeStatusPayload(
            statusData.currentBranch,
            statusData.fileStatuses,
            statusData.targetAheadBehind,
            statusData.upstreamAheadBehind,
          ),
          hashWorktreeDiffPayload(statusData.fileDiffs),
          observedAtMs,
        );
        const statusInput = {
          currentBranch: statusData.currentBranch,
          fileStatuses: statusData.fileStatuses,
          fileDiffs: statusData.fileDiffs,
          targetAheadBehind: statusData.targetAheadBehind,
          upstreamAheadBehind: statusData.upstreamAheadBehind,
          snapshot,
        };
        return yield* Effect.try({
          try: () =>
            gitWorktreeStatusSchema.parse(
              statusData.gitConflict
                ? {
                    ...statusInput,
                    gitConflict: { ...statusData.gitConflict, workingDir: workingDirectory },
                  }
                : statusInput,
            ),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    commitsAheadBehind(input) {
      return Effect.gen(function* () {
        const { repoPath, targetBranch, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const aheadBehind = yield* gitPort.commitsAheadBehind(workingDirectory, targetBranch);
        return yield* Effect.try({
          try: () => commitsAheadBehindSchema.parse(aheadBehind),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    switchBranch(input) {
      return Effect.gen(function* () {
        const { repoPath, branch, create } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, undefined);
        const currentBranch = yield* gitPort.switchBranch(workingDirectory, branch, create);
        return yield* Effect.try({
          try: () => gitCurrentBranchSchema.parse(currentBranch),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    createWorktree(input) {
      return Effect.gen(function* () {
        const { repoPath, worktreePath, branch, createBranch } = input;
        yield* validateWorktreePathSegments(worktreePath);
        const config = yield* requireSettingsConfig(settingsConfig);
        const files = yield* requireWorktreeFiles(worktreeFiles);
        const canonicalRepoPath = yield* resolveGitWorkingDirectory(gitPort, repoPath, undefined);
        const repoSettings = yield* readRepoSettingsOf(
          { files: yield* requireRepositoryFiles(repositoryFiles), settingsConfig: config },
          yield* findRepoConfigByPath(config, canonicalRepoPath),
        );
        const repoConfig = yield* requireShared(repoSettings, ["worktreeCopyPaths"]);
        yield* gitPort.createWorktree(canonicalRepoPath, worktreePath, branch, createBranch);
        yield* files
          .copyConfiguredPaths(canonicalRepoPath, worktreePath, repoConfig.worktreeCopyPaths)
          .pipe(
            Effect.catch((error) =>
              Effect.gen(function* () {
                const cleanupError = yield* cleanupFailedCreatedWorktree(
                  gitPort,
                  canonicalRepoPath,
                  worktreePath,
                  branch,
                  createBranch,
                );
                return yield* Effect.fail(
                  new HostOperationError({
                    operation: "git.create_worktree.copy_configured_paths",
                    message: `Configured worktree copy failed: ${String(error)}${cleanupError}`,
                    cause: error,
                  }),
                );
              }),
            ),
          );
        return yield* Effect.try({
          try: () =>
            gitWorktreeSummarySchema.parse({
              branch,
              worktreePath,
            }),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    removeWorktree(input) {
      return Effect.gen(function* () {
        const { repoPath, worktreePath, force } = input;
        const config = yield* requireSettingsConfig(settingsConfig);
        const files = yield* requireWorktreeFiles(worktreeFiles);
        const canonicalRepoPath = yield* resolveGitWorkingDirectory(gitPort, repoPath, undefined);
        yield* removeWorktreeAndFilesystemPath(
          {
            gitPort,
            settingsConfig: config,
            worktreeFiles: files,
          },
          {
            repoPath: canonicalRepoPath,
            worktreePath,
            force,
            missingOutsideManagedRootPathPolicy: "fail",
          },
        );
        return { ok: true };
      });
    },
    fetchRemote(input) {
      return Effect.gen(function* () {
        const { repoPath, targetBranch, workingDir, force } = input;
        const fetch = yield* requireRemoteFetch(remoteFetch);
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const remotes = yield* gitPort.resolveFetchRemotes(workingDirectory, targetBranch);
        if (remotes.length === 0) {
          return {
            outcome: "skipped_no_remote",
            output:
              "Skipped git fetch because no applicable remote is configured for this repo or branch.",
          } satisfies GitFetchRemoteResult;
        }
        // The worktrees of a repository share its remote branches, so the repository is the key.
        const fetchRepoPath = yield* gitPort.canonicalizePath(repoPath);
        // Each remote has its own shared fetch, so the remotes fetch together.
        const results = yield* Effect.forEach(
          remotes,
          (remote) => fetch.fetch({ repoPath: fetchRepoPath, remote, force }),
          { concurrency: "unbounded" },
        );
        const outputs = results.flatMap((result) =>
          result.outcome === "fetched" ? [result.output] : [],
        );
        if (outputs.length === 0) {
          return {
            outcome: "skipped_recent",
            output: "Skipped git fetch because a fetch of the last 5 minutes updated each remote.",
          } satisfies GitFetchRemoteResult;
        }
        return { outcome: "fetched", output: outputs.join("\n") } satisfies GitFetchRemoteResult;
      });
    },
    pullBranch(input) {
      return Effect.gen(function* () {
        const { repoPath, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const result = yield* gitPort.pullBranch(workingDirectory);
        return yield* Effect.try({
          try: () => gitPullBranchResultSchema.parse(result),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    commitAll(input) {
      return Effect.gen(function* () {
        const { repoPath, message, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        if (input.expectedBranch) {
          yield* requireCheckout(gitPort, workingDirectory, input.expectedBranch);
        }
        const result = yield* gitPort.commitAll(workingDirectory, message);
        return yield* Effect.try({
          try: () => gitCommitAllResultSchema.parse(result),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    pushBranch(input) {
      return Effect.gen(function* () {
        const { repoPath, branch, remote, workingDir, setUpstream, forceWithLease } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const result = yield* gitPort.pushBranch(workingDirectory, branch, {
          remote,
          setUpstream: setUpstream ?? false,
          forceWithLease: forceWithLease ?? false,
        });
        return yield* Effect.try({
          try: () => gitPushBranchResultSchema.parse(result),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    rebaseBranch(input) {
      return Effect.gen(function* () {
        const { repoPath, targetBranch, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const result = yield* gitPort.rebaseBranch(workingDirectory, targetBranch);
        return yield* Effect.try({
          try: () => gitRebaseBranchResultSchema.parse(result),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    rebaseAbort(input) {
      return Effect.gen(function* () {
        const { repoPath, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const result = yield* gitPort.rebaseAbort(workingDirectory);
        return yield* Effect.try({
          try: () => gitRebaseAbortResultSchema.parse(result),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    abortConflict(input) {
      return Effect.gen(function* () {
        const { repoPath, operation, workingDir } = input;
        const workingDirectory = yield* resolveGitWorkingDirectory(gitPort, repoPath, workingDir);
        const result = yield* gitPort.abortConflict(workingDirectory, operation);
        return yield* Effect.try({
          try: () => gitConflictAbortResultSchema.parse(result),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
  };
};
