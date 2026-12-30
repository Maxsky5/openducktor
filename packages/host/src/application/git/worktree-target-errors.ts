import { Effect } from "effect";
import {
  errorMessage,
  type HostError,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
import { CurrentRunner, type RunnerRegistryPort } from "../../ports/runner-registry-port";

export type WorktreeTargetErrorContext = {
  runner?: string | undefined;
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
const resolveRunnerLabel = (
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

const targetErrorDetails = (context: WorktreeTargetErrorContext) => ({
  repository: context.repository,
  repoPath: context.repoPath,
  targetBranch: context.target,
  ...(context.runner && { runner: context.runner }),
  ...(context.remote && { remote: context.remote }),
});

/** Builds an actionable error when fetching a remote target fails before worktree creation. */
const worktreeTargetFetchFailure = (
  context: WorktreeTargetErrorContext & { runner: string },
  cause: HostError,
) =>
  new HostOperationError({
    operation: "worktree.fetch_target",
    message: `Could not fetch target ${context.target} for repository ${context.repository} on runner ${context.runner}: ${ensureSentence(errorMessage(cause))} Retry or select another target branch.`,
    cause,
    details: targetErrorDetails(context),
  });

/** Builds an actionable error when a remote or local target branch does not exist. */
export const worktreeTargetMissingError = (context: WorktreeTargetErrorContext) => {
  const location = context.runner
    ? `repository ${context.repository} on runner ${context.runner}`
    : `repository ${context.repository}`;
  return new HostValidationError({
    field: "targetBranch",
    message: context.remote
      ? `Target branch ${context.target} no longer exists on remote ${context.remote} for ${location}. Retry or select another target branch.`
      : `Target branch ${context.target} does not exist in ${location}. Retry or select another target branch.`,
    details: targetErrorDetails(context),
  });
};

/**
 * Formats user-facing target fetch and missing-target errors for one worktree start or restore.
 * Resolves the runner display name lazily only when an error is actually produced.
 */
export const createWorktreeTargetErrors = (input: {
  runners?: Pick<RunnerRegistryPort, "list"> | undefined;
  runnerId?: string | null | undefined;
  repoPath: string;
  workspaceName?: string | null | undefined;
  target: string;
  remote: string | null;
}) => {
  const repository = formatRepositoryLabel(input.repoPath, input.workspaceName);
  const resolveContext = () =>
    resolveRunnerLabel(input.runners, input.runnerId).pipe(
      Effect.map((runner) => ({
        runner,
        repository,
        repoPath: input.repoPath,
        target: input.target,
        remote: input.remote,
      })),
    );
  return {
    failFetch: (cause: HostError) =>
      resolveContext().pipe(
        Effect.flatMap((context) => Effect.fail(worktreeTargetFetchFailure(context, cause))),
      ),
    failMissing: () =>
      resolveContext().pipe(
        Effect.flatMap((context) => Effect.fail(worktreeTargetMissingError(context))),
      ),
  };
};

export type WorktreeTargetErrors = ReturnType<typeof createWorktreeTargetErrors>;
