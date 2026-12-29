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
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import {
  type CreateGitServiceInput,
  type GitScopeInput,
  readWorkspaceCheckout,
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

export const createGitService = (ports: CreateGitServiceInput): GitService => {
  const { gitPort, checkoutReads, filesystem, worktreeBases, worktreeFiles, remoteFetch } = ports;
  /** The canonical directory of a request: the checkout folder or one of its worktrees. */
  const resolveDirectory = (scope: GitScopeInput) =>
    Effect.gen(function* () {
      const { repoPath } = yield* readWorkspaceCheckout(ports, scope.workspaceId);
      return yield* checkoutReads.resolveGitDirectory({
        repoPath,
        workingDir: scope.workingDir,
        readContext: scope.readContext,
      });
    });
  return {
    ...createGitLocalChangeMethods(gitPort, checkoutReads, resolveDirectory),
    cancelClone: (destination) => gitPort.cancelClone(destination),
    canonicalizePath(input) {
      return gitPort.canonicalizePath(input.repoPath);
    },
    getBranches(input) {
      return Effect.gen(function* () {
        const workingDirectory = yield* resolveDirectory({ workspaceId: input.workspaceId });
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
        const workingDirectory = yield* resolveDirectory(input);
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
      return resolveDirectory(input).pipe(
        Effect.flatMap((workingDirectory) =>
          checkoutReads.readComparisonTarget(workingDirectory, input.target),
        ),
      );
    },
    getStatus(input) {
      return Effect.gen(function* () {
        const workingDirectory = yield* resolveDirectory(input);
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
    getFilePatch(input) {
      return resolveDirectory(input).pipe(
        Effect.flatMap((directory) => gitPort.getFilePatch(directory, input)),
      );
    },
    getDiff(input) {
      return Effect.gen(function* () {
        const { targetBranch } = input;
        const workingDirectory = yield* resolveDirectory(input);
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
        const { targetBranch, diffScope } = input;
        const workingDirectory = yield* resolveDirectory(input);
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
        const { targetBranch } = input;
        const workingDirectory = yield* resolveDirectory(input);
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
        const { workspaceId, branch, create } = input;
        const workingDirectory = yield* resolveDirectory({ workspaceId });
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
    removeWorktree(input) {
      return Effect.gen(function* () {
        const { workspaceId, worktreePath, force } = input;
        const checkout = yield* readWorkspaceCheckout(ports, workspaceId);
        const canonicalRepoPath = yield* checkoutReads.resolveGitDirectory({
          repoPath: checkout.repoPath,
        });
        yield* removeWorktreeAndFilesystemPath(
          { gitPort, filesystem, worktreeFiles },
          {
            repoPath: canonicalRepoPath,
            worktreePath,
            force,
            managedWorktreeBasePath: worktreeBases.managedBase(checkout),
            missingOutsideManagedRootPathPolicy: "fail",
          },
        );
        return { ok: true };
      });
    },
    fetchRemote(input) {
      return Effect.gen(function* () {
        const { workspaceId, targetBranch, workingDir, force } = input;
        const { repoPath } = yield* readWorkspaceCheckout(ports, workspaceId);
        const workingDirectory = yield* checkoutReads.resolveGitDirectory({ repoPath, workingDir });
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
          (remote) => remoteFetch.fetch({ repoPath: fetchRepoPath, remote, force }),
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
        const workingDirectory = yield* resolveDirectory(input);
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
        const { message } = input;
        const workingDirectory = yield* resolveDirectory(input);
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
        const { branch, remote, setUpstream, forceWithLease } = input;
        const workingDirectory = yield* resolveDirectory(input);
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
        const { targetBranch } = input;
        const workingDirectory = yield* resolveDirectory(input);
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
        const workingDirectory = yield* resolveDirectory(input);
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
        const { operation } = input;
        const workingDirectory = yield* resolveDirectory(input);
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
