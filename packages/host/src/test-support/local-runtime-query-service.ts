import { createSessionFoldersTestDouble } from "./session-folders";
import type { RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  createAgentRuntimeQueryService,
  type AgentRuntimeQueryDependencies,
} from "../application/runtimes/agent-runtime-query-service";
import {
  createRuntimeQueryReads,
  type RuntimeQueryReadDependencies,
} from "../application/runner-steps/runtimes/runtime-query-reads";
import type { FilesystemPort } from "../ports/filesystem-port";
import type { MachineGitPort } from "../ports/git-port";
import type { MachinePathsPort } from "../ports/machine-paths-port";
import { createWorktreeBases } from "../application/runner-steps/worktrees/worktree-locations";
import { createFilesystemPortTestDouble, createGitPortTestDouble } from "./service-test-doubles";
import { createMachinePathsTestDouble } from "./worktree-bases";
import { createCheckoutReads } from "../application/runner-steps/git/checkout-reads";

/** The server parts of a runtime query service, and the runner parts of its reads. */
export type LocalRuntimeQueryServiceDependencies = Omit<
  AgentRuntimeQueryDependencies,
  "reads" | "settingsConfig"
> &
  Pick<RuntimeQueryReadDependencies, "adapters" | "runtimeRegistry" | "worktreeGates"> &
  Partial<Pick<RuntimeQueryReadDependencies, "publishLive" | "readModelPreferences">> &
  Pick<RuntimeQueryReadDependencies["managedWorktrees"], "worktreeFiles"> & {
    /** The saved workspace of the server, with the checkout that the runner keeps. */
    repoConfig: RepoConfig;
    gitPort: Partial<MachineGitPort>;
    filesystem: Pick<FilesystemPort, "canonicalize">;
    paths: Partial<MachinePathsPort>;
    /** The session folders of No project. */
    folders?: Parameters<typeof createSessionFoldersTestDouble>[0];
  };

/**
 * A runtime query service of the server whose reads run on local runner parts, as the runner core
 * runs them. The checkout reads run on the test Git port.
 */
export const createLocalRuntimeQueryService = ({
  repoConfig,
  adapters,
  runtimeRegistry,
  worktreeGates,
  worktreeFiles,
  gitPort,
  filesystem,
  paths: machinePaths,
  folders,
  publishLive = () => {},
  readModelPreferences = (_, id) => Effect.succeed({ name: id }),
  ...server
}: LocalRuntimeQueryServiceDependencies) => {
  const { checkouts: bindings, ...saved } = repoConfig;
  const checkout = bindings[0]?.checkout;
  const paths = createMachinePathsTestDouble(machinePaths);
  const machineFilesystem = createFilesystemPortTestDouble(filesystem);
  const worktreeBases = createWorktreeBases(paths);
  const checkouts = {
    read: (workspaceId: string) =>
      Effect.succeed(
        checkout
          ? {
              workspaceId,
              repoPath: checkout.repoPath,
              worktreeBasePath: checkout.worktreeBasePath ?? null,
            }
          : null,
      ),
  };
  const sessionFolders = createSessionFoldersTestDouble(folders);
  return createAgentRuntimeQueryService({
    ...server,
    settingsConfig: { readRepoConfig: () => Effect.succeed(saved) },
    reads: createRuntimeQueryReads({
      publishLive,
      readModelPreferences,
      checkouts,
      checkoutReads: createCheckoutReads({
        git: createGitPortTestDouble(gitPort),
        filesystem: machineFilesystem,
        worktreeBases,
        checkouts,
        sessionFolders,
      }),
      sessionFolders,
      worktreeGates,
      runtimeRegistry,
      adapters,
      managedWorktrees: { filesystem: machineFilesystem, worktreeBases, worktreeFiles },
    }),
  });
};
