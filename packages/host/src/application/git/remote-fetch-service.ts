import { Clock, type Duration, Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createKeyedSharedFlight } from "../../effect/shared-flight";
import { remoteFetchRefspecsCoverMapping } from "../../domain/git/git-fetch-refspecs";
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

/** Runner-local fetch service that also guarantees target-ref coverage for worktree starts. */
export type RunnerRemoteFetchService = RemoteFetchService & {
  /**
   * Forces a fetch covering `sourceRef` -> `trackingRef` on `remote`. Shares the standard remote
   * fetch flight when `remote.<remote>.fetch` already maps that pair without excluding it;
   * otherwise runs a shared single-ref fetch without pruning unrelated tracking refs.
   */
  fetchTargetRef(input: {
    repoPath: string;
    remote: string;
    sourceRef: string;
    trackingRef: string;
  }): Effect.Effect<RemoteTargetFetchResult, RemoteFetchError>;
};

export const createRemoteFetchService = (
  gitPort: Pick<MachineGitPort, "fetchRemote" | "readRemoteFetchRefspecs" | "fetchRemoteTargetRef">,
): RunnerRemoteFetchService => {
  // The remote branches of a repository are the same for each of its worktrees.
  const fetchedAt = new Map<string, number>();
  const flights = createKeyedSharedFlight<string, string, RemoteFetchError>();
  const targetFlights = createKeyedSharedFlight<
    string,
    RemoteTargetFetchResult,
    RemoteFetchError
  >();

  const remoteFlightKey = (repoPath: string, remote: string): string =>
    `${repoPath}\u0000${remote}`;

  const withFetchTimeout = <A>(
    effect: Effect.Effect<A, RemoteFetchError>,
    remote: string,
    details: Record<string, string>,
  ): Effect.Effect<A, RemoteFetchError> =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: FETCH_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new HostOperationError({
              operation: "git.fetch",
              message: `git fetch ${remote} did not finish in time.`,
              details,
            }),
          ),
      }),
    );

  const runFetch = (key: string, repoPath: string, remote: string) =>
    withFetchTimeout(gitPort.fetchRemote(repoPath, remote), remote, { repoPath, remote }).pipe(
      Effect.tap(() => Clock.currentTimeMillis.pipe(Effect.map((now) => fetchedAt.set(key, now)))),
    );

  const runTargetRefFetch = (
    repoPath: string,
    remote: string,
    sourceRef: string,
    trackingRef: string,
  ) =>
    withFetchTimeout(
      gitPort.fetchRemoteTargetRef(repoPath, remote, sourceRef, trackingRef),
      remote,
      { repoPath, remote, sourceRef, trackingRef },
    );

  return {
    fetch: ({ repoPath, remote, force }) =>
      Effect.gen(function* () {
        const key = remoteFlightKey(repoPath, remote);
        const lastFetch = fetchedAt.get(key);
        const now = yield* Clock.currentTimeMillis;
        if (!force && lastFetch !== undefined && now - lastFetch < FRESH_FOR_MS) {
          return { outcome: "fresh" } as const;
        }
        const output = yield* flights.run(key, runFetch(key, repoPath, remote));
        return { outcome: "fetched", output } as const;
      }),
    fetchTargetRef: ({ repoPath, remote, sourceRef, trackingRef }) =>
      Effect.gen(function* () {
        const refspecs = yield* gitPort.readRemoteFetchRefspecs(repoPath, remote);
        if (remoteFetchRefspecsCoverMapping(refspecs, sourceRef, trackingRef)) {
          const remoteKey = remoteFlightKey(repoPath, remote);
          const output = yield* flights.run(remoteKey, runFetch(remoteKey, repoPath, remote));
          return { outcome: "fetched", output } as const;
        }
        const targetKey = `${remoteFlightKey(repoPath, remote)}\u0000${sourceRef}\u0000${trackingRef}`;
        return yield* targetFlights.run(
          targetKey,
          runTargetRefFetch(repoPath, remote, sourceRef, trackingRef),
        );
      }),
  };
};
