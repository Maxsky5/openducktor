import { Effect } from "effect";
import type { WorkspaceSettingsService } from "../application/workspaces/workspace-settings-service";
import { createWorktreeOwnerPaths } from "../application/runner-steps/tasks/worktree-owner-paths";
import {
  createWorktreeBases,
  createWorktreeLocations,
  reportedCheckouts,
} from "../application/runner-steps/worktrees/worktree-locations";
import type { RunnerSettingsPort, RunnerSettingsReadPort } from "../ports/runner-settings-port";
import type { FilesystemPort } from "../ports/filesystem-port";
import type { MachinePathsPort } from "../ports/machine-paths-port";
import type { WorktreeOwnerPathsPort } from "../ports/task-cleanup-port";
import type {
  RunnerWorkspaceCheckoutsPort,
  WorkspaceCheckoutRecord,
} from "../ports/workspace-checkouts-port";
import type { MachineGitPort } from "../ports/git-port";
import type { WorktreeBasesPort } from "../ports/worktree-bases-port";
import type { WorktreeFilePort } from "../ports/worktree-file-port";
import { createWorkspaceCheckoutsTestDouble } from "./runner-store-test-doubles";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  unexpectedSyncCall,
} from "./service-test-doubles";

/** The paths of a test machine. Another path method that the test does not give fails each call. */
export const createMachinePathsTestDouble = (
  overrides: Partial<MachinePathsPort> = {},
): MachinePathsPort => ({
  dataFolder: () => unexpectedSyncCall("machine paths", "dataFolder"),
  // Each check of a repository folder reads this root. No test repository is in it.
  sessionFoldersRoot: () => "/test-data/session-folders",
  defaultWorktreeBasePath: () => unexpectedSyncCall("machine paths", "defaultWorktreeBasePath"),
  defaultRepoWorktreeBasePath: () =>
    unexpectedSyncCall("machine paths", "defaultRepoWorktreeBasePath"),
  resolveConfiguredPath: () => unexpectedSyncCall("machine paths", "resolveConfiguredPath"),
  join: () => unexpectedSyncCall("machine paths", "join"),
  ...overrides,
});

/** The worktree bases of the runner rule over the paths of a test machine. */
export const createTestWorktreeBases = (paths: Partial<MachinePathsPort> = {}): WorktreeBasesPort =>
  createWorktreeBases(createMachinePathsTestDouble(paths));

/**
 * The owner path reads of a test runner over its file doubles. The runner resolves each task
 * worktree with `paths` and the checkout records of `checkouts`, which are empty by default.
 */
export const createTestWorktreeOwnerPaths = ({
  worktreeFiles,
  filesystem,
  paths = {},
  checkouts = createWorkspaceCheckoutsTestDouble(),
}: {
  worktreeFiles: Pick<WorktreeFilePort, "resolveWorktreeRemovalPath">;
  filesystem: Pick<FilesystemPort, "exists">;
  paths?: Partial<MachinePathsPort>;
  checkouts?: Pick<RunnerWorkspaceCheckoutsPort, "read">;
}): WorktreeOwnerPathsPort =>
  createWorktreeOwnerPaths({
    worktreeFiles,
    filesystem,
    locations: createWorktreeLocations({
      checkouts,
      bases: createTestWorktreeBases(paths),
      git: createGitPortTestDouble({}),
      filesystem,
    }),
  });

/**
 * The checkout records of a test runner that hold the checkouts of the saved settings, as the
 * runner store holds them in production. Without settings, the runner has no checkout.
 */
export const runnerCheckoutsOfSettings = (
  settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig"> | undefined,
): Pick<RunnerWorkspaceCheckoutsPort, "read"> => ({
  read: (workspaceId) =>
    settings === undefined
      ? Effect.succeed(null)
      : settings.getLocalRepoConfig(workspaceId).pipe(
          Effect.map(({ checkouts }) => checkouts[0]?.checkout),
          Effect.map((checkout) =>
            checkout
              ? {
                  workspaceId,
                  repoPath: checkout.repoPath,
                  worktreeBasePath: checkout.worktreeBasePath ?? null,
                }
              : null,
          ),
          // A test fails when its settings double cannot read the checkout.
          Effect.orDie,
        ),
});

/**
 * The worktree locations of a test runner: its checkout records, and the worktree bases of the
 * runner rule over `paths`.
 */
export const createTestWorktreeLocations = ({
  paths = {},
  checkouts = [],
  git = createGitPortTestDouble({}),
  filesystem = createFilesystemPortTestDouble({}),
}: {
  paths?: Partial<MachinePathsPort>;
  checkouts?: readonly WorkspaceCheckoutRecord[];
  git?: Pick<MachineGitPort, "canonicalizePath">;
  filesystem?: Pick<FilesystemPort, "exists">;
}) =>
  createWorktreeLocations({
    checkouts: createWorkspaceCheckoutsTestDouble(checkouts),
    bases: createTestWorktreeBases(paths),
    git,
    filesystem,
  });

/**
 * The settings of a runner store as the runner reports them to the server: each checkout gets its
 * worktree bases by the runner rule over `paths`.
 */
export const withReportedCheckouts = <Store extends Pick<RunnerSettingsPort, "readValues">>(
  store: Store,
  paths: MachinePathsPort,
): Store & RunnerSettingsReadPort => {
  const bases = createWorktreeBases(paths);
  return {
    ...store,
    readValues: () =>
      store.readValues().pipe(
        Effect.map((values) => ({
          ...values,
          checkouts: reportedCheckouts(bases, values.checkouts),
        })),
      ),
  };
};
