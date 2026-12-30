import { Effect } from "effect";
import {
  errorMessage,
  type HostError,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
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
 * Ensures `reference` is covered by `fetchRemote(repoPath, remote)`, which fetches
 * `+refs/heads/*:refs/remotes/${remote}/*` with `--prune`.
 */
export const verifyRemoteFetchCoverage = (repoPath: string, remote: string, reference: string) => {
  const prefix = remoteTrackingRefPrefix(remote);
  if (reference.startsWith(prefix) && reference.length > prefix.length) {
    return Effect.void;
  }
  return Effect.fail(
    new HostOperationError({
      operation: "worktreeStart.fetchTarget",
      message: `Remote fetch for ${remote} updates ${prefix}* and does not cover target reference ${reference}.`,
      details: { repoPath, remote, reference },
    }),
  );
};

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
