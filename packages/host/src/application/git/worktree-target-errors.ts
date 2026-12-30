import { Effect } from "effect";
import {
  errorMessage,
  type HostError,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
import {
  extractRemoteTrackingBranchName,
  remoteFetchRefspecsCoverBranch,
} from "../../domain/git/git-fetch-refspecs";
import type { MachineGitPort } from "../../ports/git-port";
import { CurrentRunner, type RunnerRegistryPort } from "../../ports/runner-registry-port";

export type WorktreeTargetErrorContext = {
  runner: string;
  repository: string;
  repoPath: string;
  target: string;
  remote: string | null;
};

/** Combines a workspace name and checkout path for user-facing Git errors. */
export const formatRepositoryLabel = (repoPath: string, workspaceName?: string | null): string => {
  const name = workspaceName?.trim();
  return name ? `${name} (${repoPath})` : repoPath;
};

/** Reads the display name of a runner when registered, else its runner ID. */
export const resolveRunnerLabel = (
  runners: Pick<RunnerRegistryPort, "list"> | undefined,
  runnerId?: string | null,
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const resolvedId = runnerId ?? (yield* CurrentRunner)?.authority.runnerId ?? null;
    if (!resolvedId) return "selected runner";
    if (!runners) return resolvedId;
    return yield* runners.list().pipe(
      Effect.map(
        ({ runners: list }) =>
          list.find((row) => row.runnerId === resolvedId)?.displayName ?? resolvedId,
      ),
      Effect.catch(() => Effect.succeed(resolvedId)),
    );
  });

const ensureSentence = (text: string): string => {
  const trimmed = text.trim();
  if (!trimmed) return "Unknown error.";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

const targetErrorDetails = (context: WorktreeTargetErrorContext) => {
  const base = {
    runner: context.runner,
    repository: context.repository,
    repoPath: context.repoPath,
    targetBranch: context.target,
  };
  return context.remote ? { ...base, remote: context.remote } : base;
};

/** The remote-tracking ref prefix updated and pruned by `fetchRemote(repoPath, remote)`. */
export const remoteTrackingRefPrefix = (remote: string): string => `refs/remotes/${remote}/`;

/**
 * Ensures `reference` is a tracking ref under `refs/remotes/<remote>/` and returns its branch name.
 */
export const verifyRemoteFetchCoverage = (repoPath: string, remote: string, reference: string) =>
  Effect.suspend(() => {
    const branch = extractRemoteTrackingBranchName(remote, reference);
    if (branch !== null) {
      return Effect.succeed(branch);
    }
    const prefix = remoteTrackingRefPrefix(remote);
    return Effect.fail(
      new HostOperationError({
        operation: "worktreeStart.fetchTarget",
        message: `Remote fetch for ${remote} updates ${prefix}* and does not cover target reference ${reference}.`,
        details: { repoPath, remote, reference },
      }),
    );
  });

/**
 * Ensures `remote.<upstreamRemote>.fetch` maps `refs/heads/<branch>` to
 * `refs/remotes/<upstreamRemote>/<branch>` before creating a new branch whose upstream will point
 * at `upstreamRemote`. Preserves the user's existing fetch settings and stops before creation when
 * Git would refuse to resolve `@{upstream}` for the new branch.
 */
export const requireRemoteUpstreamFetchMapping = (
  git: Pick<MachineGitPort, "readRemoteFetchRefspecs">,
  repoPath: string,
  upstreamRemote: string,
  branch: string,
) =>
  Effect.gen(function* () {
    const refspecs = yield* git.readRemoteFetchRefspecs(repoPath, upstreamRemote);
    if (remoteFetchRefspecsCoverBranch(refspecs, upstreamRemote, branch)) {
      return;
    }
    return yield* new HostValidationError({
      field: "upstream",
      message: `Cannot configure upstream ${upstreamRemote}/${branch} in repository ${repoPath}: remote.${upstreamRemote}.fetch does not map refs/heads/${branch} to refs/remotes/${upstreamRemote}/${branch}. Add a matching fetch refspec (for example, git -C "${repoPath}" config --add remote.${upstreamRemote}.fetch "+refs/heads/*:refs/remotes/${upstreamRemote}/*") or select a local target branch.`,
      details: { repoPath, branch, upstreamRemote },
    });
  });

/** Builds an actionable error when fetching a remote target fails before worktree creation. */
export const worktreeTargetFetchFailure = (context: WorktreeTargetErrorContext, cause: HostError) =>
  new HostOperationError({
    operation: "worktree.fetch_target",
    message: `Could not fetch target ${context.target} for repository ${context.repository} on runner ${context.runner}: ${ensureSentence(errorMessage(cause))} Retry or select another target branch.`,
    cause,
    details: targetErrorDetails(context),
  });

/** Builds an actionable error when a remote or local target branch does not exist. */
export const worktreeTargetMissingError = (context: WorktreeTargetErrorContext) =>
  new HostValidationError({
    field: "targetBranch",
    message: context.remote
      ? `Target branch ${context.target} no longer exists on remote ${context.remote} for repository ${context.repository} on runner ${context.runner}. Retry or select another target branch.`
      : `Target branch ${context.target} does not exist in repository ${context.repository} on runner ${context.runner}. Retry or select another target branch.`,
    details: targetErrorDetails(context),
  });
