import {
  createServerSavedRepoConfigReads,
  createServerWorkspaceSettingsReads,
} from "../../../adapters/runner-link/runner-side/server-reads";
import { createGitService } from "../../../application/git/git-service";
import { createRemoteFetchService } from "../../../application/git/remote-fetch-service";
import { createGitWorktreeCreationService } from "../../../application/git/workspace-worktree-creation";
import {
  createGitCommandHandlers,
  createGitWorktreeCreationCommandHandlers,
} from "../../../interface/commands/git-command-handlers";
import { createGitOperationHandlers } from "../../../interface/runner-link/runner/git-operation-handlers";
import type { MachineCheckoutReadPort } from "../../../ports/checkout-read-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { RepositoryFilesPort } from "../../../ports/repository-files-port";
import type { ServerRequestPort } from "../../../ports/server-request-port";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";

/**
 * The Git service of the runner. The Git commands read the checkouts of the runner, so a command
 * of a remote runner costs one round trip. The server reaches the shared fetch through `git.*`
 * operations.
 */
export const createGitRunnerServices = (
  server: ServerRequestPort,
  machine: {
    git: MachineGitPort;
    filesystem: FilesystemPort;
    worktreeFiles: MachineWorktreeFilePort;
    repositoryFiles: RepositoryFilesPort;
    paths: MachinePathsPort;
    worktreeBases: WorktreeBasesPort;
    store: { checkouts: RunnerWorkspaceCheckoutsPort };
  },
  checkoutReads: MachineCheckoutReadPort,
  runnerId: string,
) => {
  // The Git panel and merge detection share one fetch of each remote.
  const remoteFetch = createRemoteFetchService(machine.git);
  const service = createGitService({
    gitPort: machine.git,
    checkoutReads,
    filesystem: machine.filesystem,
    checkouts: machine.store.checkouts,
    workspaceSettings: createServerWorkspaceSettingsReads(server, machine),
    worktreeBases: machine.worktreeBases,
    worktreeFiles: machine.worktreeFiles,
    remoteFetch,
  });
  return {
    commands: {
      ...createGitCommandHandlers(service),
      // The copy paths of `git_create_worktree` are server settings.
      ...createGitWorktreeCreationCommandHandlers(
        createGitWorktreeCreationService({
          git: machine.git,
          checkoutReads,
          worktreeFiles: machine.worktreeFiles,
          settings: { files: machine.repositoryFiles, checkouts: machine.store.checkouts },
          repoConfigs: {
            settingsConfig: createServerSavedRepoConfigReads(server),
            runnerId,
            checkouts: machine.store.checkouts,
          },
        }),
      ),
    },
    operations: createGitOperationHandlers(machine.git, remoteFetch),
  };
};
