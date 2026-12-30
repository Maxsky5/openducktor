import { Clock, type Duration, Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createKeyedSharedFlight } from "../../effect/shared-flight";
import { remoteFetchRefspecsCoverBranch } from "../../domain/git/git-fetch-refspecs";
import type { GitPortError, MachineGitPort } from "../../ports/git-port";

/** A fetch of the last 5 minutes is current enough for a fetch that nobody asked for. */
const FRESH_FOR_MS = 5 * 60 * 1000;

/** A fetch that runs longer fails, so a remote that does not answer cannot block its callers. */
const FETCH_TIMEOUT: Duration.Input = "60 seconds";

type RemoteFetchError = GitPortError | HostOperationError;

type RemoteFetchResult = { outcome: "fetched"; output: string } | { outcome: "fresh" };

export type RemoteTargetFetchResult =
  | { outcome: "fetched"; output: string }
  | { outcome: "missing" };

/**
 * The one way the host fetches a remote. The Git panel, merge detection, background refreshes, and
 * worktree starts share it, so they do not fetch the same remote twice.
 */
export type RemoteFetchService = {
  /**
   * Fetches the configured refspecs of one remote of a repository. A call while a fetch of that
   * remote runs waits for it. Without `force`, a remote that a fetch of the last 5 minutes updated
   * is fresh and no fetch runs. A manual Refresh and Check again use `force`.
   */
  fetch(input: {
    repoPath: string;
    remote: string;
    force: boolean;
  }): Effect.Effect<RemoteFetchResult, RemoteFetchError>;
};

/** Runner-local fetch service that also guarantees target-branch coverage for worktree starts. */
export type RunnerRemoteFetchService = RemoteFetchService & {
  /**
   * Forces a fetch covering `refs/heads/<branch>` -> `refs/remotes/<remote>/<branch>`. Shares the
   * standard remote fetch flight when `remote.<remote>.fetch` already maps that branch; otherwise
   * runs a shared single-branch fetch without pruning unrelated tracking refs.
   */
  fetchTargetBranch(input: {
    repoPath: string;
    remote: string;
    branch: string;
  }): Effect.Effect<RemoteTargetFetchResult, RemoteFetchError>;
};

export const createRemoteFetchService = (
  gitPort: Pick<MachineGitPort, "fetchRemote"> &
    Partial<Pick<MachineGitPort, "readRemoteFetchRefspecs" | "fetchRemoteTargetBranch">>,
): RunnerRemoteFetchService => {
  // The remote branches of a repository are the same for each of its worktrees.
  const fetchedAt = new Map<string, number>();
  const flights = createKeyedSharedFlight<string, string, RemoteFetchError>();
  const targetFlights = createKeyedSharedFlight<
    string,
    RemoteTargetFetchResult,
    RemoteFetchError
  >();

  const runFetch = (key: string, repoPath: string, remote: string) =>
    gitPort.fetchRemote(repoPath, remote).pipe(
      Effect.timeoutOrElse({
        duration: FETCH_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new HostOperationError({
              operation: "git.fetch",
              message: `git fetch ${remote} did not finish in time.`,
              details: { repoPath, remote },
            }),
          ),
      }),
      Effect.tap(() => Clock.currentTimeMillis.pipe(Effect.map((now) => fetchedAt.set(key, now)))),
    );

  const runTargetBranchFetch = (repoPath: string, remote: string, branch: string) =>
    gitPort.fetchRemoteTargetBranch!(repoPath, remote, branch).pipe(
      Effect.timeoutOrElse({
        duration: FETCH_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new HostOperationError({
              operation: "git.fetch",
              message: `git fetch ${remote} did not finish in time.`,
              details: { repoPath, remote, branch },
            }),
          ),
      }),
    );

  return {
    fetch: ({ repoPath, remote, force }) =>
      Effect.gen(function* () {
        const key = `${repoPath}\u0000${remote}`;
        const lastFetch = fetchedAt.get(key);
        const now = yield* Clock.currentTimeMillis;
        if (!force && lastFetch !== undefined && now - lastFetch < FRESH_FOR_MS) {
          return { outcome: "fresh" } as const;
        }
        const output = yield* flights.run(key, runFetch(key, repoPath, remote));
        return { outcome: "fetched", output } as const;
      }),
    fetchTargetBranch: ({ repoPath, remote, branch }) =>
      Effect.gen(function* () {
        const remoteKey = `${repoPath}\u0000${remote}`;
        if (!gitPort.readRemoteFetchRefspecs || !gitPort.fetchRemoteTargetBranch) {
          const output = yield* flights.run(remoteKey, runFetch(remoteKey, repoPath, remote));
          return { outcome: "fetched", output } as const;
        }
        const refspecs = yield* gitPort.readRemoteFetchRefspecs(repoPath, remote);
        if (remoteFetchRefspecsCoverBranch(refspecs, remote, branch)) {
          const output = yield* flights.run(remoteKey, runFetch(remoteKey, repoPath, remote));
          return { outcome: "fetched", output } as const;
        }
        const targetKey = `${repoPath}\u0000${remote}\u0000${branch}`;
        return yield* targetFlights.run(targetKey, runTargetBranchFetch(repoPath, remote, branch));
      }),
  };
};
