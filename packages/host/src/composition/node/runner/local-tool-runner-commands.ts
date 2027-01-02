import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import {
  createServerSettingsConfigReads,
  createServerTaskReads,
  createServerWorkspaceSessionReads,
  createServerWorkspaceSettingsReads,
  type RunnerLocalCheckouts,
  type RunnerLocalValues,
} from "../../../adapters/runner-link/runner-side/server-reads";
import { createSystemDiagnosticsService } from "../../../application/diagnostics/system-diagnostics-service";
import { createFilesystemService } from "../../../application/filesystem/filesystem-service";
import { createMachineResourcesService } from "../../../application/machine-resources/machine-resources-service";
import { createWorkspaceProcessService } from "../../../application/processes/workspace-process-service";
import { createOpenInToolsService } from "../../../application/system/open-in-tools-service";
import { readManagedProcesses } from "../../../infrastructure/process/managed-processes";
import { createFilesystemCommandHandlers } from "../../../interface/commands/filesystem-command-handlers";
import { createMachineResourcesCommandHandlers } from "../../../interface/commands/machine-resources-command-handlers";
import { createOpenInToolsCommandHandlers } from "../../../interface/commands/open-in-tools-command-handlers";
import { createSystemDiagnosticsCommandHandlers } from "../../../interface/commands/system-diagnostics-command-handlers";
import { createSystemPlatformCommandHandlers } from "../../../interface/commands/system-platform-command-handlers";
import { createWorkspaceProcessCommandHandlers } from "../../../interface/commands/workspace-process-command-handlers";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { ServerRequestPort } from "../../../ports/server-request-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import type { TaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { NodeHostDefaultPorts } from "./node-machine-ports";

/** The adapters of the local tools. Only the runner holds the ones that the server never uses. */
export type NodeRunnerLocalTools = Pick<
  NodeHostDefaultPorts,
  | "configDir"
  | "machineResources"
  | "openInTools"
  | "processInspector"
  | "shellProcessIds"
  | "systemCommands"
  | "toolDiscovery"
  | "userEnvironment"
>;

/**
 * The runner handlers of the local tool commands. The Processes view reads the workspaces, the
 * saved settings, and the task and Workspace Session directories from the server. It reads the
 * branch claims from the store of the runner.
 */
export const createLocalToolRunnerCommandHandlers = (
  server: ServerRequestPort,
  {
    localTools: tools,
    ...machine
  }: {
    git: MachineGitPort;
    filesystem: FilesystemPort;
    worktreeBases: WorktreeBasesPort;
    sessionFolders: MachineSessionFoldersPort;
    localTools: NodeRunnerLocalTools;
    store: RunnerLocalCheckouts["store"] &
      RunnerLocalValues["store"] & { taskBranchClaims: Pick<TaskBranchClaimsPort, "list"> };
  },
) => ({
  ...createFilesystemCommandHandlers(createFilesystemService(machine.filesystem)),
  ...createOpenInToolsCommandHandlers(createOpenInToolsService(tools.openInTools)),
  ...createSystemDiagnosticsCommandHandlers(createSystemDiagnosticsService(tools)),
  ...createSystemPlatformCommandHandlers(),
  ...createMachineResourcesCommandHandlers(
    createMachineResourcesService({
      port: tools.machineResources,
      checkouts: machine.store.checkouts,
      worktreeBases: machine.worktreeBases,
      configRoot: tools.configDir.root,
    }),
  ),
  ...createWorkspaceProcessCommandHandlers(
    createWorkspaceProcessService({
      git: machine.git,
      filesystem: machine.filesystem,
      settingsConfig: createServerSettingsConfigReads(server, machine),
      worktreeBases: machine.worktreeBases,
      sessionFolders: machine.sessionFolders,
      taskOwnership: createServerTaskReads(server),
      branchClaims: machine.store.taskBranchClaims,
      workspaceSessions: createServerWorkspaceSessionReads(server),
      workspaceSettings: createServerWorkspaceSettingsReads(server, machine),
      inspector: tools.processInspector,
      pathPlatform: process.platform === "win32" ? "windows" : "posix",
      stopForcesExit: process.platform === "win32",
      // The host process and its shell never show in the view.
      hostProcessIds: () => [process.pid, ...tools.shellProcessIds()],
      managedProcesses: readManagedProcesses,
    }),
  ),
});
