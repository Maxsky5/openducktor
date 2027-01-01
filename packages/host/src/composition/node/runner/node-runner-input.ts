import { createSqliteRuntimeProfileStore } from "../../../adapters/sqlite/runner-store/sqlite-runtime-profiles-store";
import type { HeadlessSecrets } from "../../../infrastructure/security/headless-secret-store";
import type { Effect } from "effect";
import type { GeneratedImageWorkers } from "../../../adapters/attachments/generated-image-worker-client";
import { createClaudeSessionMetadataAdapter } from "../../../adapters/claude/claude-session-metadata-adapter";
import {
  type McpBridgeDiscoveryMode,
  resolveMcpBridgeDiscoveryPath,
} from "../../../adapters/mcp/mcp-bridge-discovery-file";
import type { createMcpHostBridgeServer } from "../../../adapters/mcp/mcp-host-bridge-server";
import { createMachinePaths } from "../../../adapters/filesystem/machine-paths-adapter";
import { createOperationGuard } from "../../../infrastructure/local-ipc/operation-guard";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { RuntimeStarterPort } from "../../../ports/runtime-registry-port";
import type { HostLifecycleLogger } from "../../host-lifecycle";
import type { NodeHostEnvironment } from "../shared/node-host-environment";
import type { NodeRunnerMachinePorts } from "./node-runner-machine-ports";
import type { NodeMachinePorts } from "./node-machine-ports";
import {
  createNodeRuntimeProfileService,
  type NodeRuntimeProfileSource,
} from "./node-runtime-profile-composition";
import { createNodeQueueAttachments } from "./queue-attachment-composition";
import type { createNodeRunnerStore } from "./runner-store-composition";

export type NodeRunnerInput = {
  runnerId: string;
  secrets?: HeadlessSecrets | undefined;
  /** The host process of the runner. The runtimes and the MCP host bridge name it. */
  hostInstanceId: string;
  clientVersion: string;
  environment: NodeHostEnvironment;
  machine: NodeMachinePorts;
  /** The runner store. The runner closes it in its last stop phase. */
  store: ReturnType<typeof createNodeRunnerStore>;
  /** The runner stops the image workers in its stop phases. */
  imageWorkers: Pick<GeneratedImageWorkers, "prepareHistory" | "shutdown">;
  lifecycleLogger: HostLifecycleLogger;
  mcpBridge: {
    discoveryMode: McpBridgeDiscoveryMode;
    /** Replaces the MCP host bridge server, for example in tests. */
    configured: typeof createMcpHostBridgeServer | undefined;
  };
  /** Replaces the native runtime starters, for example in tests. */
  runtimeStarter: RuntimeStarterPort | undefined;
  runtimeProfileSource?: NodeRuntimeProfileSource | undefined;
  reportFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>;
};

/** Gives each part of the runner core the machine ports that it needs. */
export const createNodeRunnerMachinePorts = ({
  hostInstanceId,
  clientVersion,
  environment,
  machine,
  store,
  secrets,
  imageWorkers,
  lifecycleLogger,
  mcpBridge,
  runtimeProfileSource,
}: NodeRunnerInput): NodeRunnerMachinePorts => {
  const { configDir, readEnv, startupEnv } = environment;
  return {
    git: machine.git,
    worktreeFiles: machine.worktreeFiles,
    repositoryFiles: machine.repositoryFiles,
    filesystem: machine.filesystem,
    paths: createMachinePaths(configDir.root),
    store: store.ports,
    tryGuard: createOperationGuard(configDir.root),
    runtimeSettings: {
      runtimeProfiles: createNodeRuntimeProfileService({
        ...(runtimeProfileSource ?? {
          profileStore: createSqliteRuntimeProfileStore({ runnerStore: store.manager }),
          configRoot: configDir.root,
        }),
        headless: secrets,
        readEnv,
      }),
      runnerSettings: store.ports.runnerSettings,
      createUsageIndex: machine.createUsageIndex,
      runtimeHealth: machine.runtimeHealth,
      readEnv,
      clientVersion,
    },
    browser: {
      engine: machine.browserEngine,
      automation: machine.browserAutomation,
      video: machine.browserVideo,
      configRoot: configDir.root,
      lifecycleLogger,
    },
    sessionTools: {
      generatedImageFiles: machine.generatedImageFiles,
      claudeSessionMetadata: createClaudeSessionMetadataAdapter(readEnv),
    },
    mcpBridge: {
      discoveryPath: resolveMcpBridgeDiscoveryPath(mcpBridge.discoveryMode, startupEnv),
      hostInstanceId,
      lifecycleLogger,
      configured: mcpBridge.configured,
    },
    workspaceTools: {
      terminalPty: machine.terminalPty,
      readEnv,
      localAttachments: machine.localAttachments,
      queueAttachments: createNodeQueueAttachments(machine.localAttachments, configDir),
    },
    localTools: {
      configDir,
      openInTools: machine.openInTools,
      processInspector: machine.processInspector,
      machineResources: machine.machineResources,
      shellProcessIds: machine.shellProcessIds,
      systemCommands: machine.systemCommands,
      toolDiscovery: machine.toolDiscovery,
      userEnvironment: environment.userEnvironment,
    },
    lifecycle: {
      logger: lifecycleLogger,
      stopImageWorkers: () => imageWorkers.shutdown,
      closeStore: () => store.manager.dispose(),
    },
  };
};
