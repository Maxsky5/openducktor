import { Effect } from "effect";
import {
  createServerRepoConfigReads,
  createServerSavedRepoConfigReads,
  createServerWorkspaceSessionReads,
  createServerWorkspaceSettingsReads,
  type RunnerLocalCheckouts,
} from "../../../adapters/runner-link/runner-side/server-reads";
import { createRepoActionService } from "../../../application/actions/repo-action-service";
import {
  readRepoSettingsOf,
  readSavedCheckout,
} from "../../../application/workspaces/shared-repo-settings-reads";
import { createRepoActionCommandHandlers } from "../../../interface/commands/repo-action-command-handlers";
import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { RepoSettingsReader } from "../../../application/workspaces/workspace-settings-model";
import type { RepositoryFilesPort } from "../../../ports/repository-files-port";
import { createLocalAttachmentService } from "../../../application/attachments/local-attachment-service";
import { createTerminalService } from "../../../application/terminals/terminal-service";
import { createTaskWorktreeService } from "../../../application/tasks/worktrees/task-worktree-service";
import { createLocalTaskWorktreeReads } from "../../../application/runner-steps/tasks/task-worktree-reads";
import type { WorktreeLocations } from "../../../application/runner-steps/worktrees/worktree-locations";
import { createLocalAttachmentCommandHandlers } from "../../../interface/commands/local-attachment-command-handlers";
import { createTerminalCommandHandlers } from "../../../interface/commands/terminal-command-handlers";
import { createTerminalLaunchEnvironment } from "../../../infrastructure/terminals/terminal-launch-environment";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { ProcessStartAdmissionPort } from "../../../ports/process-start-admission-port";
import type { QueueAttachments } from "../../../ports/queue-attachment-port";
import type { ServerRequestPort } from "../../../ports/server-request-port";
import type { SystemCommandPort } from "../../../ports/system-command-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { NodeHostDefaultPorts } from "./node-machine-ports";
import { createWorkspaceToolOperationHandlers } from "../../../interface/runner-link/runner/workspace-tool-operation-handlers";

/**
 * The adapters of the terminals, the local attachments, and the attachment files of the saved
 * message queues. Only the runner holds the PTY.
 */
export type NodeRunnerWorkspaceToolPorts = Pick<
  NodeHostDefaultPorts,
  "terminalPty" | "readEnv" | "localAttachments"
> & { queueAttachments: QueueAttachments };

/**
 * The terminals and the local attachments of the runner. The terminals read the workspace settings
 * and the Workspace Sessions of their owners from the server. They take a process start ticket of the
 * server for each start, and check the admission of the server for each write.
 */
export const createWorkspaceToolRunnerServices = (
  link: { server: ServerRequestPort },
  machine: {
    git: MachineGitPort;
    filesystem: FilesystemPort;
    worktreeBases: RunnerLocalCheckouts["worktreeBases"];
    sessionFolders: MachineSessionFoldersPort;
    store: { checkouts: RunnerWorkspaceCheckoutsPort };
    locations: Pick<WorktreeLocations, "requireTaskWorktree">;
    repositoryFiles: RepositoryFilesPort;
    workspaceTools: NodeRunnerWorkspaceToolPorts;
    localTools: { systemCommands: SystemCommandPort };
  },
  runnerId: string,
  processStartAdmission: ProcessStartAdmissionPort,
) => {
  const settings = createServerWorkspaceSettingsReads(link.server, machine);
  const { checkouts } = machine.store;
  const readRepoSettings: RepoSettingsReader["readRepoSettings"] = (workspace) =>
    readSavedCheckout(
      { settingsConfig: createServerSavedRepoConfigReads(link.server), runnerId, checkouts },
      workspace,
    ).pipe(
      Effect.flatMap(({ config: saved, machine: inventory }) =>
        readRepoSettingsOf({ files: machine.repositoryFiles, checkouts }, saved, inventory),
      ),
    );
  const terminalService = Effect.runSync(
    createTerminalService({
      readRepoSettings,
      runnerId,
      processStartAdmission,
      filesystem: machine.filesystem,
      git: machine.git,
      sessionFolders: machine.sessionFolders,
      taskWorktrees: createTaskWorktreeService({
        savedRepoConfigs: createServerRepoConfigReads(link.server),
        worktreeReads: createLocalTaskWorktreeReads(machine.filesystem, machine.locations),
      }),
      workspaceSessions: { settings, store: createServerWorkspaceSessionReads(link.server) },
      ptyPort: machine.workspaceTools.terminalPty,
      launchEnvironment: createTerminalLaunchEnvironment({
        readEnv: machine.workspaceTools.readEnv,
      }),
    }),
  );
  const attachments = createLocalAttachmentService(machine.workspaceTools.localAttachments);
  return {
    terminalService,
    /** The staged files of the runner, where the browser also stages its annotation images. */
    attachments,
    operations: createWorkspaceToolOperationHandlers(
      terminalService,
      attachments,
      machine.workspaceTools.queueAttachments,
    ),
    commands: {
      ...createTerminalCommandHandlers(terminalService),
      // The saved actions are workspace settings of the server and the settings file of the checkout.
      ...createRepoActionCommandHandlers(
        createRepoActionService({ terminals: terminalService, settings: { readRepoSettings } }),
      ),
      ...createLocalAttachmentCommandHandlers(attachments),
    },
  };
};
