import {
  createServerWorkspaceSessionReads,
  createServerWorkspaceSettingsReads,
  type RunnerLocalCheckouts,
} from "../../../adapters/runner-link/runner-side/server-reads";
import { createWorkspaceFilesService } from "../../../application/filesystem/workspace-files-service";
import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { WorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import {
  createWorkspaceSessionFileAccess,
  scopeFilesToChats,
} from "../../../application/workspaces/workspace-session-file-access";
import { createWorkspaceFilesCommandHandlers } from "../../../interface/commands/workspace-files-command-handlers";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { ServerRequestPort } from "../../../ports/server-request-port";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";

/**
 * The workspace files of the runner. A chat file request reads the saved Workspace Session and the
 * workspace settings from the server, and holds the worktree read gate of the runner, so archive
 * does not remove the chat directory during the request.
 */
export const createWorkspaceFileRunnerServices = (
  server: ServerRequestPort,
  machine: RunnerLocalCheckouts & {
    git: MachineGitPort;
    filesystem: FilesystemPort;
    sessionFolders: MachineSessionFoldersPort;
    worktreeFiles: Pick<WorktreeFilePort, "resolveWorktreeRemovalPath">;
  },
  worktreeGates: Pick<WorktreeGates, "runWorktreeRead">,
) => {
  const files = scopeFilesToChats(
    createWorkspaceFilesService(machine.filesystem, machine.git, machine.sessionFolders),
    createWorkspaceSessionFileAccess({
      settings: createServerWorkspaceSettingsReads(server, machine),
      store: createServerWorkspaceSessionReads(server),
      git: machine.git,
      sessionFolders: machine.sessionFolders,
      filesystem: machine.filesystem,
      worktreeFiles: machine.worktreeFiles,
      lifecycle: worktreeGates,
    }),
  );
  return {
    /** Ends the tree refreshes and clears their views. The quiesce phase runs it. */
    dispose: files.dispose,
    commands: createWorkspaceFilesCommandHandlers(files),
  };
};
