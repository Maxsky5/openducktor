import type { Effect } from "effect";
import type { HostError, HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { NodeRunnerStorePorts } from "../../../interface/runner-link/runner/runner-store-operation-handlers";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import type { TryGuard } from "../../../ports/operation-guard-port";
import type { MachineRepositoryFilesPort } from "../../../ports/repository-files-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import type { HostLifecycleLogger } from "../../host-lifecycle";
import type { NodeRunnerBrowserPorts } from "./browser-runner-services";
import type { NodeRunnerLocalTools } from "./local-tool-runner-commands";
import type { NodeRunnerMcpBridgePorts } from "./mcp-bridge-runner-services";
import type { NodeRunnerRuntimeSettingsTools } from "./runtime-settings-runner-services";
import type { NodeRunnerSessionToolPorts } from "./session-tool-runner-services";
import type { NodeRunnerWorkspaceToolPorts } from "./workspace-tool-runner-services";

/** The machine ports that the runner owns. The server reaches them only through runner operations. */
export type NodeRunnerMachinePorts = {
  git: MachineGitPort;
  worktreeFiles: MachineWorktreeFilePort;
  repositoryFiles: MachineRepositoryFilesPort;
  filesystem: FilesystemPort;
  paths: MachinePathsPort;
  localTools: NodeRunnerLocalTools;
  /** The runner store adapters: checkouts, runner settings, and branch claims. */
  store: NodeRunnerStorePorts;
  /** The PTY of the terminals and the staged files of the local attachments. */
  workspaceTools: NodeRunnerWorkspaceToolPorts;
  /** The runtime profiles, the Usage index, and the runtime checks. */
  runtimeSettings: NodeRunnerRuntimeSettingsTools;
  /** The browser engine and the config root of the browser files and the HTML previews. */
  browser: NodeRunnerBrowserPorts;
  /** The discovery file and the logs of the MCP host bridge. */
  mcpBridge: NodeRunnerMcpBridgePorts;
  /** The files of the generated images and the native Claude metadata. */
  sessionTools: NodeRunnerSessionToolPorts;
  /** The lifecycle log, and the process resources that the runner stops in its stop phases. */
  lifecycle: NodeRunnerLifecyclePorts;
  /** Reserves an operation between the processes that share the config directory. */
  tryGuard: TryGuard;
};

/** The lifecycle log of the runner, and the resources that the process root opened for it. */
export type NodeRunnerLifecyclePorts = {
  logger: HostLifecycleLogger;
  stopImageWorkers: () => Effect.Effect<void, HostError>;
  closeStore: () => Effect.Effect<void, HostOperationErrorAggregate>;
};
