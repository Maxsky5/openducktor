import type {
  BranchAutoUpdateSnapshot,
  BranchUpdateOutcome,
  BranchUpdateResult,
  RunnersListResult,
  RunnerWorkspaceRef,
  WorkspaceRef,
} from "@openducktor/contracts";
import { RUNNER_BRANCH_UPDATE_CAPABILITY } from "@openducktor/contracts/runner-link";
import { runnerWorkspaceKey } from "@openducktor/core";
import { Clock, Deferred, Effect, Exit, type Fiber, FiberSet, Scope } from "effect";
import { checkoutBranch } from "../../domain/task";
import { requireCheckout } from "../../domain/workspace-checkout";
import { ensureSentence, errorMessage, HostValidationError } from "../../effect/host-errors";
import { createSerialLane } from "../../effect/serial-gate";
import {
  type RunnerConnection,
  type RunnerRegistryPort,
  withRunner,
} from "../../ports/runner-registry-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TargetBranchUpdatePort } from "../../ports/target-branch-update-port";
import { readRunnerFailure } from "../runners/runner-failure";
import { requireShared } from "../workspaces/shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "../workspaces/shared-setting-needs";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-service";

const MINUTE_MS = 60_000;

export type BranchAutoUpdateDependencies = {
  runners: {
    registry: Pick<RunnerRegistryPort, "list" | "listBindings" | "resolve" | "isCurrent">;
    subscribe(listener: (list: RunnersListResult) => void): () => void;
  };
  settingsConfig: Pick<SettingsConfigPort, "readConfig">;
  workspaceSettings: Pick<WorkspaceSettingsService, "readRepoSettings">;
  targetBranches: TargetBranchUpdatePort;
  publish(snapshot: BranchAutoUpdateSnapshot): void;
  logFailure(message: string): Effect.Effect<void>;
};

/**
 * Updates the default target branch of each workspace that asks for it, in the checkout of each
 * online runner. It keeps the last result of each checkout in memory only.
 */
export type BranchAutoUpdateService = {
  start(): Effect.Effect<void>;
  /** Applies saved settings. It does not wait for the updates that start. */
  settingsChanged(): void;
  getSnapshot(workspace: WorkspaceRef): BranchAutoUpdateSnapshot;
  /** Starts the next update of a checkout now, and gives the results after it. */
  updateNow(
    checkout: RunnerWorkspaceRef,
  ): Effect.Effect<BranchAutoUpdateSnapshot, HostValidationError>;
  shutdown(): Effect.Effect<void>;
};

/** The updates of one checkout while one process of its runner is online. */
type CheckoutLoop = {
  readonly workspaceId: string;
  readonly runnerId: string;
  readonly instanceId: string | null;
  intervalMinutes: number;
  /** True when the user asked for an update that did not start yet. */
  dueNow: boolean;
  /** Completes when `intervalMinutes` or `dueNow` changes, so the wait computes its end again. */
  woken: Deferred.Deferred<void>;
  /** Completes at the end of the update that runs or comes next, and when the loop ends. */
  updateEnded: Deferred.Deferred<void>;
  result: BranchUpdateResult | null;
  fiber: Fiber.Fiber<void> | null;
};

/** The facts of a checkout that must have a loop. */
type WantedCheckout = Pick<
  CheckoutLoop,
  "workspaceId" | "runnerId" | "instanceId" | "intervalMinutes"
>;

const failed = (branch: string | null, message: string): BranchUpdateOutcome => ({
  outcome: "failed",
  branch,
  message,
});
/** A failure with its own action keeps its text. Any other failure only shows it in the details. */
const failureOf = (branch: string | null, cause: Error): BranchUpdateOutcome =>
  cause instanceof HostValidationError || readRunnerFailure(cause)
    ? failed(branch, ensureSentence(errorMessage(cause)))
    : {
        outcome: "failed",
        branch,
        message: "OpenDucktor could not check this branch. Read the error details and try again.",
        details: errorMessage(cause),
      };

/** The result of a failed update, or null when the runner left and its result is not known. */
const failureOutcome = (branch: string | null, cause: Error) =>
  readRunnerFailure(cause)?.kind === "outcome_unknown" ? null : failureOf(branch, cause);

export const createBranchAutoUpdateService = ({
  runners,
  settingsConfig,
  workspaceSettings,
  targetBranches,
  publish,
  logFailure,
}: BranchAutoUpdateDependencies): BranchAutoUpdateService => {
  const loops = new Map<string, CheckoutLoop>();
  const reconciles = createSerialLane();
  let reconcileQueued = false;
  let fork: ((effect: Effect.Effect<void>) => Fiber.Fiber<void>) | null = null;
  let scope: Scope.Closeable | null = null;
  let unsubscribe: (() => void) | null = null;

  const getSnapshot = ({ workspaceId }: WorkspaceRef): BranchAutoUpdateSnapshot => ({
    workspaceId,
    checkouts: [...loops.values()].flatMap(({ runnerId, result, ...loop }) =>
      loop.workspaceId === workspaceId ? [{ runnerId, result }] : [],
    ),
  });

  const isActive = (loop: CheckoutLoop) => loops.get(runnerWorkspaceKey(loop)) === loop;

  /** Forgets a loop and its result. The fiber of the loop ends on its own or by an interrupt. */
  const removeLoop = (loop: CheckoutLoop) => {
    if (isActive(loop)) {
      loops.delete(runnerWorkspaceKey(loop));
      publish(getSnapshot(loop));
    }
    Deferred.doneUnsafe(loop.updateEnded, Effect.void);
  };

  const wake = (loop: CheckoutLoop) => {
    const { woken } = loop;
    loop.woken = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(woken, Effect.void);
  };

  const setInterval = (loop: CheckoutLoop, intervalMinutes: number) => {
    if (loop.intervalMinutes === intervalMinutes) return;
    loop.intervalMinutes = intervalMinutes;
    wake(loop);
  };

  /**
   * One update of a checkout. It reads the settings again, because another process can change them.
   * `stopped` means that the workspace no longer wants updates, and null that the runner left
   * before it gave a result.
   */
  const updateCheckout = (loop: CheckoutLoop, connection: RunnerConnection) =>
    Effect.gen(function* () {
      const read = yield* Effect.result(
        workspaceSettings.readRepoSettings({ workspaceId: loop.workspaceId }),
      );
      if (read._tag === "Failure") return failureOutcome(null, read.failure);
      const { branchAutoUpdate, closed, removal } = read.success.local;
      if (!branchAutoUpdate.enabled || closed || removal) return "stopped" as const;
      setInterval(loop, branchAutoUpdate.intervalMinutes);
      const settings = yield* Effect.result(requireShared(read.success, DEFAULT_TARGET_SETTINGS));
      // The message of a broken settings file already names the action.
      if (settings._tag === "Failure") return failed(null, settings.failure.message);
      const targetBranch = settings.success.defaultTargetBranch;
      const branch = checkoutBranch(targetBranch);
      if (!connection.capabilities.includes(RUNNER_BRANCH_UPDATE_CAPABILITY))
        return failed(
          branch,
          "The OpenDucktor version on this runner is too old for automatic branch updates. Update OpenDucktor on this runner.",
        );
      const updated = yield* Effect.result(
        requireCheckout(settings.success).pipe(
          Effect.flatMap(({ repoPath }) => targetBranches.update({ repoPath, targetBranch })),
        ),
      );
      return updated._tag === "Failure" ? failureOutcome(branch, updated.failure) : updated.success;
    }).pipe((update) => withRunner(connection, update));

  /** Waits until the interval after `endedAt` is over, or until the user asks for an update. */
  const waitForNextUpdate = (loop: CheckoutLoop, endedAt: number) =>
    Effect.gen(function* () {
      for (;;) {
        const remaining =
          endedAt + loop.intervalMinutes * MINUTE_MS - (yield* Clock.currentTimeMillis);
        if (remaining <= 0 || loop.dueNow) return;
        yield* Effect.raceFirst(Effect.sleep(remaining), Deferred.await(loop.woken));
      }
    });

  /** One update on the current connection of the runner. */
  const updateOnce = (loop: CheckoutLoop) =>
    Effect.gen(function* () {
      const { runnerId, workspaceId } = loop;
      const resolved = yield* Effect.result(runners.registry.resolve({ runnerId, workspaceId }));
      if (resolved._tag === "Failure")
        // A runner that left or lost the workspace publishes a change, which starts a new loop.
        // Nothing publishes the end of another failure, such as a database error.
        return readRunnerFailure(resolved.failure)
          ? ("stopped" as const)
          : failureOf(null, resolved.failure);
      const outcome = yield* updateCheckout(loop, resolved.success);
      return runners.registry.isCurrent(resolved.success) ? outcome : null;
    });

  const runLoop = (loop: CheckoutLoop) =>
    Effect.gen(function* () {
      for (;;) {
        loop.dueNow = false;
        const outcome = yield* updateOnce(loop);
        if (outcome === "stopped") return;
        const endedAt = yield* Clock.currentTimeMillis;
        if (!isActive(loop)) return;
        if (outcome) {
          loop.result = { ...outcome, checkedAt: new Date(endedAt).toISOString() };
          publish(getSnapshot(loop));
        }
        const { updateEnded } = loop;
        loop.updateEnded = Deferred.makeUnsafe<void>();
        Deferred.doneUnsafe(updateEnded, Effect.void);
        yield* waitForNextUpdate(loop, endedAt);
      }
    }).pipe(Effect.ensuring(Effect.sync(() => removeLoop(loop))));

  /** The checkouts that need updates now: an open workspace with the option, and an online runner. */
  const readWanted = () =>
    Effect.gen(function* () {
      const [{ workspaces }, bindings, list] = yield* Effect.all(
        [settingsConfig.readConfig(), runners.registry.listBindings(), runners.registry.list()],
        { concurrency: "unbounded" },
      );
      const online = new Map(
        list.runners.flatMap((runner) =>
          runner.status === "online" ? [[runner.runnerId, runner.instanceId] as const] : [],
        ),
      );
      const wanted = new Map<string, WantedCheckout>();
      for (const binding of bindings) {
        const workspace = workspaces[binding.workspaceId];
        const instanceId = online.get(binding.runnerId);
        if (instanceId === undefined || !workspace?.branchAutoUpdate.enabled) continue;
        if (workspace.closed || workspace.removal) continue;
        wanted.set(runnerWorkspaceKey(binding), {
          ...binding,
          instanceId,
          intervalMinutes: workspace.branchAutoUpdate.intervalMinutes,
        });
      }
      return wanted;
    });

  const reconcile = Effect.gen(function* () {
    const read = yield* Effect.result(readWanted());
    if (read._tag === "Failure")
      // The running loops stay safe, because each update reads the option again.
      return yield* logFailure(
        `Automatic branch updates could not read the workspaces: ${errorMessage(read.failure)}`,
      );
    const wanted = read.success;
    for (const [key, loop] of loops) {
      const next = wanted.get(key);
      if (next?.instanceId === loop.instanceId) {
        setInterval(loop, next.intervalMinutes);
        continue;
      }
      removeLoop(loop);
      loop.fiber?.interruptUnsafe();
    }
    for (const [key, checkout] of wanted) {
      if (loops.has(key) || !fork) continue;
      const loop: CheckoutLoop = {
        ...checkout,
        dueNow: false,
        woken: Deferred.makeUnsafe<void>(),
        updateEnded: Deferred.makeUnsafe<void>(),
        result: null,
        fiber: null,
      };
      loops.set(key, loop);
      publish(getSnapshot(loop));
      loop.fiber = fork(runLoop(loop));
    }
  });

  /** One queued reconcile covers every change until it reads the state. */
  const requestReconcile = () => {
    if (!fork || reconcileQueued) return;
    reconcileQueued = true;
    fork(
      reconciles.run(
        Effect.suspend(() => {
          reconcileQueued = false;
          return reconcile;
        }),
      ),
    );
  };

  return {
    start: () =>
      Effect.gen(function* () {
        if (scope) return;
        scope = Scope.makeUnsafe();
        const fibers = yield* Scope.provide(FiberSet.make<void>(), scope);
        fork = yield* FiberSet.runtime(fibers)();
        unsubscribe = runners.subscribe(requestReconcile);
        requestReconcile();
      }),
    settingsChanged: requestReconcile,
    getSnapshot,
    updateNow: (checkout) =>
      Effect.gen(function* () {
        const loop = loops.get(runnerWorkspaceKey(checkout));
        if (!loop)
          return yield* new HostValidationError({
            field: "runnerId",
            message:
              "This runner does not update the branch of this workspace. Check that the runner is online and that automatic updates are on in the repository settings.",
          });
        // The loop can run as soon as it wakes, so the end to wait for comes first.
        const { updateEnded } = loop;
        loop.dueNow = true;
        wake(loop);
        yield* Deferred.await(updateEnded);
        return getSnapshot(checkout);
      }),
    shutdown: () =>
      Effect.gen(function* () {
        unsubscribe?.();
        fork = null;
        loops.clear();
        if (scope) yield* Scope.close(scope, Exit.void);
      }),
  };
};
