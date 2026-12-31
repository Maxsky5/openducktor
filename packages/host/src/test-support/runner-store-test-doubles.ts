import { Effect } from "effect";
import { changedTrustRecord } from "../application/workspaces/shared-files-trust";
import { HostValidationError } from "../effect/host-errors";
import { inventoryOf } from "../application/workspaces/runner-settings-reads";
import type {
  RunnerSettingsPort,
  RunnerSettingsReadPort,
  ServerRunnerSettingsReadPort,
} from "../ports/runner-settings-port";
import type { MachinePathsPort } from "../ports/machine-paths-port";
import { reportedCheckouts } from "../application/runner-steps/worktrees/worktree-locations";
import { createTestWorktreeBases } from "./worktree-bases";
import type { RunnerRuntimeValues, SharedFilesTrustRecord } from "../ports/settings-config-port";
import type {
  RunnerWorkspaceCheckoutsPort,
  WorkspaceCheckoutRecord,
} from "../ports/workspace-checkouts-port";
import type { NodeRunnerStorePorts } from "../interface/runner-link/runner/runner-store-operation-handlers";
import { TEST_RUNNER_ID } from "./runner-id";
import { createTaskBranchClaimsTestDouble } from "./task-store-test-double";

/** In-memory checkouts of the test runner, and the checkout write of a runner settings commit. */
export type WorkspaceCheckoutsTestDouble = RunnerWorkspaceCheckoutsPort & {
  /** Writes a checkout as a runner settings commit does. A new folder ends the trust. */
  readonly commitCheckout: (checkout: WorkspaceCheckoutRecord) => void;
};

/**
 * In-memory checkouts of the test runner. Trust and pending removals start empty, so no checkout is
 * trusted until a test trusts it.
 */
export const createWorkspaceCheckoutsTestDouble = (
  initial: readonly WorkspaceCheckoutRecord[] = [],
  overrides: Partial<RunnerWorkspaceCheckoutsPort> = {},
): WorkspaceCheckoutsTestDouble => {
  const checkouts = new Map(initial.map((checkout) => [checkout.workspaceId, checkout]));
  const trust = new Map<string, SharedFilesTrustRecord>();
  const pendingRemovals = new Map<string, string>();
  return {
    runnerId: () => Effect.succeed(TEST_RUNNER_ID),
    list: () => Effect.sync(() => [...checkouts.values()]),
    read: (workspaceId) => Effect.sync(() => checkouts.get(workspaceId) ?? null),
    findByRepoPath: (repoPath) =>
      Effect.sync(() =>
        [...checkouts.values()].filter((checkout) => checkout.repoPath === repoPath),
      ),
    create: (checkout) =>
      Effect.gen(function* () {
        const current = checkouts.get(checkout.workspaceId);
        if (!current) {
          checkouts.set(checkout.workspaceId, checkout);
          return { inserted: true };
        }
        if (current.repoPath !== checkout.repoPath)
          return yield* new HostValidationError({
            field: "workspaceId",
            message: `Workspace ID ${checkout.workspaceId} already belongs to ${current.repoPath} on this runner, so ${checkout.repoPath} cannot use it. Choose another workspace ID.`,
          });
        return { inserted: false };
      }),
    forget: (workspaceId) =>
      Effect.sync(() => {
        checkouts.delete(workspaceId);
        trust.delete(workspaceId);
        pendingRemovals.delete(workspaceId);
      }),
    readTrust: (workspaceId) => Effect.sync(() => trust.get(workspaceId) ?? null),
    updateTrust: (workspaceId, change) =>
      Effect.suspend(() => {
        const checkout = checkouts.get(workspaceId);
        if (!checkout)
          return Effect.fail(
            new HostValidationError({
              field: "workspaceId",
              message: `Workspace ${workspaceId} has no checkout on its runner.`,
            }),
          );
        const next = changedTrustRecord(trust.get(workspaceId) ?? null, checkout.repoPath, change);
        if (next) trust.set(workspaceId, next);
        else trust.delete(workspaceId);
        return Effect.void;
      }),
    readPendingRemovalWorktree: (workspaceId) =>
      Effect.sync(() => pendingRemovals.get(workspaceId) ?? null),
    setPendingRemovalWorktree: (workspaceId, worktreePath) =>
      Effect.sync(() => {
        if (worktreePath === null) pendingRemovals.delete(workspaceId);
        else pendingRemovals.set(workspaceId, worktreePath);
      }),
    commitCheckout: (checkout) => {
      if (checkouts.get(checkout.workspaceId)?.repoPath !== checkout.repoPath)
        trust.delete(checkout.workspaceId);
      checkouts.set(checkout.workspaceId, checkout);
    },
    ...overrides,
  };
};

/**
 * The settings of a test runner: the checkouts of `checkouts` with their worktree bases by the
 * runner rule over `paths`, and the runtime machine settings of `runtimes`. A commit checks and
 * saves them, and leaves the named profiles to the test profile service.
 */
export const createRunnerSettingsTestDouble = (
  checkouts: Pick<WorkspaceCheckoutsTestDouble, "list" | "commitCheckout">,
  runtimes: Map<string, RunnerRuntimeValues> = new Map(),
  paths: Partial<MachinePathsPort> = {},
): Omit<RunnerSettingsPort, "readValues"> & RunnerSettingsReadPort => {
  const readCurrent = () =>
    checkouts.list().pipe(
      Effect.map((list) => ({
        checkouts: new Map(
          list.map(({ workspaceId, repoPath, worktreeBasePath }) => [
            workspaceId,
            { repoPath, worktreeBasePath },
          ]),
        ),
        runtimes: new Map(runtimes),
      })),
    );
  return {
    readValues: () =>
      readCurrent().pipe(
        Effect.map((values) => ({
          runnerId: TEST_RUNNER_ID,
          checkouts: reportedCheckouts(createTestWorktreeBases(paths), values.checkouts),
          runtimes: values.runtimes,
        })),
      ),
    commitSettings: ({ defaults, checkouts: saved }) =>
      Effect.gen(function* () {
        const current = yield* readCurrent();
        for (const [kind, values] of Object.entries(defaults)) runtimes.set(kind, values);
        let moved = false;
        for (const checkout of saved) {
          moved ||= current.checkouts.get(checkout.workspaceId)?.repoPath !== checkout.repoPath;
          checkouts.commitCheckout(checkout);
        }
        return { moved };
      }),
  };
};

/** The server settings reads over one test runner, which holds every binding that it reports. */
export const withTestInventory = <Settings extends RunnerSettingsReadPort>(
  settings: Settings,
): Settings & ServerRunnerSettingsReadPort => {
  const readInventory = () =>
    settings.readValues().pipe(
      Effect.map((values) => {
        const { runnerId } = values;
        const bindings = Array.from(values.checkouts.keys(), (workspaceId) => ({
          workspaceId,
          runnerId,
        }));
        return inventoryOf(bindings, [values], runnerId);
      }),
    );
  return { ...settings, readInventory, viewInventory: readInventory };
};

/** An empty in-memory runner store of the test runner. */
export const createRunnerStoreTestPorts = (
  overrides: Partial<NodeRunnerStorePorts> = {},
): NodeRunnerStorePorts => ({
  transfers: {
    reservedSessionIds: () => Effect.succeed(new Set<string>()),
    read: () => Effect.succeed(null),
    save: () => Effect.die("Unexpected transfer"),
    clear: () => Effect.die("Unexpected transfer"),
  },
  checkouts: createWorkspaceCheckoutsTestDouble(),
  runnerSettings: {
    readValues: () =>
      Effect.succeed({ runnerId: TEST_RUNNER_ID, checkouts: new Map(), runtimes: new Map() }),
  },
  taskBranchClaims: createTaskBranchClaimsTestDouble(),
  ...overrides,
});
