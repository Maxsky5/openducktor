import type { RunnersListResult, RunnerSummary } from "@openducktor/contracts";
import { type Duration, Effect, Fiber } from "effect";
import { errorMessage } from "../../effect/host-errors";
import type { GitPort } from "../../ports/git-port";
import {
  withRunner,
  type RunnerConnection,
  type RunnerRegistryPort,
} from "../../ports/runner-registry-port";
import type { RunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { isRunnerUnavailable } from "../runners/runner-failure";
import type { RemoteFetchService } from "./remote-fetch-service";
import { formatRepositoryLabel } from "./worktree-target-errors";

const RUNNER_GIT_REFRESH_INTERVAL: Duration.Input = "5 minutes";

/** Linked repositories refresh this many at a time per runner. */
const REPOSITORY_REFRESH_CONCURRENCY = 4;

export type RunnerGitRefreshDependencies = {
  runners: {
    registry: Pick<RunnerRegistryPort, "list" | "listBindings" | "resolve" | "isCurrent">;
    subscribe(listener: (list: RunnersListResult) => void): () => void;
  };
  runnerSettings: Pick<RunnerSettingsReadPort, "readValues">;
  git: Pick<GitPort, "canonicalizePath" | "isGitRepository" | "listRemotes">;
  remoteFetch: RemoteFetchService;
  settingsConfig: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">;
  logFailure: (message: string) => Effect.Effect<void>;
};

export type RunnerGitRefreshService = {
  /** Starts watching online runners and refreshing their linked repositories. */
  start(): Effect.Effect<void>;
  /** Stops all active runner refresh loops. */
  shutdown(): Effect.Effect<void>;
};

type ActiveRunnerLoop = {
  instanceId: string | null;
  displayName: string;
  connection: RunnerConnection | null;
  fiber: Fiber.Fiber<void, never> | null;
};

/**
 * Keeps remote-tracking refs fresh for linked repositories on every online runner. Refreshes run
 * when a runner connects or reconnects and every five minutes while it stays online, sharing the
 * runner's `RemoteFetchService` to combine concurrent fetches for the same repository and remote.
 */
export const createRunnerGitRefreshService = ({
  runners,
  runnerSettings,
  git,
  remoteFetch,
  settingsConfig,
  logFailure,
}: RunnerGitRefreshDependencies): RunnerGitRefreshService => {
  const activeLoops = new Map<string, ActiveRunnerLoop>();
  let unsubscribe: (() => void) | null = null;
  let forkWithContext: (<A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>) | null = null;
  let stopped = false;

  const refreshRepository = (
    connection: RunnerConnection,
    runnerLabel: string,
    workspaceName: string,
    repoPath: string,
  ) =>
    withRunner(
      connection,
      Effect.gen(function* () {
        const { runnerId } = connection.authority;
        const repoLabel = formatRepositoryLabel(repoPath, workspaceName);
        const inspected = yield* Effect.result(
          Effect.gen(function* () {
            const canonicalRepoPath = yield* git.canonicalizePath(repoPath);
            if (!(yield* git.isGitRepository(canonicalRepoPath))) {
              return null;
            }
            const remotes = yield* git.listRemotes(canonicalRepoPath);
            return {
              canonicalRepoPath,
              remotes: [...new Set(remotes.map((remote) => remote.name.trim()).filter(Boolean))],
            };
          }),
        );
        if (stopped || !runners.registry.isCurrent(connection)) return;
        if (inspected._tag === "Failure") {
          if (isRunnerUnavailable(inspected.failure, runnerId)) return;
          yield* logFailure(
            `Background Git fetch failed on runner ${runnerLabel} for repository ${repoLabel}: ${errorMessage(inspected.failure)}`,
          );
          return;
        }
        if (inspected.success === null || inspected.success.remotes.length === 0) return;
        const { canonicalRepoPath, remotes } = inspected.success;
        const canonicalLabel = formatRepositoryLabel(canonicalRepoPath, workspaceName);
        yield* Effect.forEach(
          remotes,
          (remote) =>
            Effect.gen(function* () {
              const fetched = yield* Effect.result(
                remoteFetch.fetch({ repoPath: canonicalRepoPath, remote, force: true }),
              );
              if (
                fetched._tag === "Success" ||
                stopped ||
                !runners.registry.isCurrent(connection)
              ) {
                return;
              }
              if (isRunnerUnavailable(fetched.failure, runnerId)) return;
              yield* logFailure(
                `Background Git fetch failed on runner ${runnerLabel} for repository ${canonicalLabel}, remote ${remote}: ${errorMessage(fetched.failure)}`,
              );
            }),
          { concurrency: "unbounded", discard: true },
        );
      }),
    );

  const refreshRunner = (connection: RunnerConnection, active: ActiveRunnerLoop) =>
    Effect.gen(function* () {
      const { runnerId } = connection.authority;
      const runnerLabel = active.displayName || runnerId;
      const [bindingsResult, valuesResult, catalogResult] = yield* Effect.all(
        [
          Effect.result(runners.registry.listBindings({ runnerId })),
          Effect.result(withRunner(connection, runnerSettings.readValues())),
          Effect.result(settingsConfig.readWorkspaceCatalogSnapshot()),
        ],
        { concurrency: 3 },
      );
      if (stopped || !runners.registry.isCurrent(connection)) return;
      if (bindingsResult._tag === "Failure") {
        if (isRunnerUnavailable(bindingsResult.failure, runnerId)) return;
        yield* logFailure(
          `Background Git fetch failed on runner ${runnerLabel}: could not list linked repositories: ${errorMessage(bindingsResult.failure)}`,
        );
        return;
      }
      if (valuesResult._tag === "Failure") {
        if (isRunnerUnavailable(valuesResult.failure, runnerId)) return;
        yield* logFailure(
          `Background Git fetch failed on runner ${runnerLabel}: could not read runner checkouts: ${errorMessage(valuesResult.failure)}`,
        );
        return;
      }
      const workspaceNames = new Map<string, string>();
      if (catalogResult._tag === "Success") {
        for (const workspace of catalogResult.success.workspaces) {
          workspaceNames.set(workspace.workspaceId, workspace.workspaceName);
        }
      }
      const linked = bindingsResult.success.flatMap(({ workspaceId }) => {
        const checkout = valuesResult.success.checkouts.get(workspaceId);
        return checkout ? [{ workspaceId, repoPath: checkout.repoPath }] : [];
      });
      yield* Effect.forEach(
        linked,
        ({ workspaceId, repoPath }) =>
          refreshRepository(
            connection,
            active.displayName || runnerId,
            workspaceNames.get(workspaceId) ?? workspaceId,
            repoPath,
          ),
        { concurrency: REPOSITORY_REFRESH_CONCURRENCY, discard: true },
      );
    });

  const startRunnerLoop = (summary: RunnerSummary) => {
    if (!forkWithContext || stopped) return;
    const { runnerId } = summary;
    const entry: ActiveRunnerLoop = {
      instanceId: summary.instanceId,
      displayName: summary.displayName,
      connection: null,
      fiber: null,
    };
    const program = Effect.gen(function* () {
      const resolved = yield* Effect.result(runners.registry.resolve({ runnerId }));
      if (resolved._tag === "Failure") {
        if (!isRunnerUnavailable(resolved.failure, runnerId)) {
          yield* logFailure(
            `Background Git fetch failed on runner ${entry.displayName || runnerId}: ${errorMessage(resolved.failure)}`,
          );
        }
        return;
      }
      const connection = resolved.success;
      entry.connection = connection;
      // Always force on connect/reconnect and on each five-minute tick so a recent foreground
      // fetch cannot skip the scheduled refresh; concurrent requests still join via `RemoteFetchService`.
      yield* refreshRunner(connection, entry);
      while (!stopped && runners.registry.isCurrent(connection)) {
        yield* Effect.sleep(RUNNER_GIT_REFRESH_INTERVAL);
        if (stopped || !runners.registry.isCurrent(connection)) break;
        yield* refreshRunner(connection, entry);
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (activeLoops.get(runnerId) === entry) {
            activeLoops.delete(runnerId);
          }
        }),
      ),
    );
    entry.fiber = forkWithContext(program);
    activeLoops.set(runnerId, entry);
  };

  const syncSnapshot = (snapshot: RunnersListResult) => {
    if (stopped) return;
    const online = new Map<string, RunnerSummary>();
    for (const runner of snapshot.runners) {
      if (runner.status === "online") {
        online.set(runner.runnerId, runner);
      }
    }
    for (const [runnerId, active] of activeLoops) {
      const current = online.get(runnerId);
      const replaced =
        current === undefined ||
        active.instanceId !== current.instanceId ||
        (active.connection !== null && !runners.registry.isCurrent(active.connection));
      if (replaced) {
        activeLoops.delete(runnerId);
        active.fiber?.interruptUnsafe();
      } else {
        active.displayName = current.displayName;
      }
    }
    for (const [runnerId, summary] of online) {
      if (!activeLoops.has(runnerId)) {
        startRunnerLoop(summary);
      }
    }
  };

  return {
    start: () =>
      Effect.gen(function* () {
        if (unsubscribe !== null) return;
        stopped = false;
        const context = yield* Effect.context<never>();
        forkWithContext = Effect.runForkWith(context);
        unsubscribe = runners.subscribe(syncSnapshot);
        const initial = yield* Effect.result(runners.registry.list());
        if (initial._tag === "Success") {
          syncSnapshot(initial.success);
        } else {
          yield* logFailure(
            `Background Git fetch could not read online runners at startup: ${errorMessage(initial.failure)}`,
          );
        }
      }),
    shutdown: () =>
      Effect.gen(function* () {
        stopped = true;
        unsubscribe?.();
        unsubscribe = null;
        const running = [...activeLoops.values()];
        activeLoops.clear();
        yield* Effect.forEach(
          running,
          ({ fiber }) => (fiber ? Fiber.interrupt(fiber) : Effect.void),
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      }),
  };
};
