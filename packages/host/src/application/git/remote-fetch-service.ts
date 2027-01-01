import { Clock, type Duration, Effect, Exit, Scope } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createKeyedSharedFlight } from "../../effect/shared-flight";
import {
  extractRemoteTrackingBranchName,
  remoteFetchRefspecsCoverMapping,
  resolveRemoteFetchSourceRef,
} from "../../domain/git/git-fetch-refspecs";
import type { GitPortError, MachineGitPort } from "../../ports/git-port";
import { MissingRemoteRefError } from "../../ports/missing-remote-ref-error";

/** A fetch of the last 5 minutes is current enough for a fetch that nobody asked for. */
const FRESH_FOR_MS = 5 * 60 * 1000;

/** A fetch that runs longer fails, so a remote that does not answer cannot block its callers. */
const FETCH_TIMEOUT: Duration.Input = "60 seconds";

type RemoteFetchError = GitPortError | HostOperationError;

type RemoteFetchResult = { outcome: "fetched"; output: string } | { outcome: "fresh" };

type RemoteTargetFetchResult = { outcome: "fetched"; output: string } | { outcome: "missing" };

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
   * Forces a fetch covering `trackingRef` on `remote`. When `sourceRef` is omitted, resolves it
   * from `remote.<remote>.fetch` (falling back to `refs/heads/<branch>`). Shares the standard
   * remote fetch flight when `remote.<remote>.fetch` already maps that pair without excluding it;
   * otherwise runs a shared single-ref fetch without pruning unrelated tracking refs.
   */
  fetchTargetRef(input: {
    repoPath: string;
    remote: string;
    sourceRef?: string | undefined;
    trackingRef: string;
  }): Effect.Effect<RemoteTargetFetchResult, RemoteFetchError>;
  /**
   * Fetches `sourceRef` of `remote` into `trackingRef` and changes no other branch. The shared fetch
   * of the remote uses the configured refspecs, which can also overwrite local branches.
   */
  fetchOnlyRef(input: {
    repoPath: string;
    remote: string;
    sourceRef: string;
    trackingRef: string;
  }): Effect.Effect<RemoteTargetFetchResult, RemoteFetchError>;
  /** Stops active background and shared fetches during runner shutdown. */
  stop(): Effect.Effect<void>;
};

export const createRemoteFetchService = (
  gitPort: Pick<MachineGitPort, "fetchRemote" | "readRemoteFetchRefspecs" | "fetchRemoteTargetRef">,
): RunnerRemoteFetchService => {
  // The remote branches of a repository are the same for each of its worktrees.
  const fetchedAt = new Map<string, number>();
  const scope = Scope.makeUnsafe();
  const flights = createKeyedSharedFlight<string, string, RemoteFetchError>({ scope });
  const targetFlights = createKeyedSharedFlight<string, RemoteTargetFetchResult, RemoteFetchError>({
    scope,
  });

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

  const fetchOnlyRef: RunnerRemoteFetchService["fetchOnlyRef"] = ({
    repoPath,
    remote,
    sourceRef,
    trackingRef,
  }) =>
    targetFlights.run(
      `${remoteFlightKey(repoPath, remote)}\u0000${sourceRef}\u0000${trackingRef}`,
      withFetchTimeout(
        gitPort.fetchRemoteTargetRef(repoPath, remote, sourceRef, trackingRef),
        remote,
        { repoPath, remote, sourceRef, trackingRef },
      ),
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
        const resolvedSourceRef =
          sourceRef ??
          resolveRemoteFetchSourceRef(refspecs, trackingRef) ??
          (() => {
            const branch = extractRemoteTrackingBranchName(remote, trackingRef);
            return branch === null ? null : `refs/heads/${branch}`;
          })();
        if (resolvedSourceRef === null) {
          return yield* new HostOperationError({
            operation: "git.fetch",
            message: `Remote fetch for ${remote} updates refs/remotes/${remote}/* and does not cover target reference ${trackingRef}.`,
            details: { repoPath, remote, trackingRef },
          });
        }
        if (remoteFetchRefspecsCoverMapping(refspecs, resolvedSourceRef, trackingRef)) {
          const remoteKey = remoteFlightKey(repoPath, remote);
          return yield* flights.run(remoteKey, runFetch(remoteKey, repoPath, remote)).pipe(
            Effect.map((output) => ({ outcome: "fetched", output }) as const),
            // The fetch can also fail for another ref, which says nothing about this target.
            Effect.catchIf(
              (failure) =>
                failure instanceof MissingRemoteRefError &&
                failure.details?.missingRef === resolvedSourceRef,
              () => Effect.succeed({ outcome: "missing" } as const),
            ),
          );
        }
        return yield* fetchOnlyRef({
          repoPath,
          remote,
          sourceRef: resolvedSourceRef,
          trackingRef,
        });
      }),
    fetchOnlyRef,
    stop: () => Scope.close(scope, Exit.void),
  };
};
