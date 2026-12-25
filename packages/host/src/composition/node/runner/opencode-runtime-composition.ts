import { createOpenCodeAgentAssetAdapter } from "../../../adapters/agent-assets/opencode-agent-asset-behavior";
import type { ManagedMcpServerResolver, WorkflowRolePolicyResolver } from "@openducktor/core";
import { createOpenCodeCreationSettings } from "../../../application/workspaces/opencode-creation-settings";
import {
  createPrepareOpencodeSessionRuntime,
  createOpenCodeRuntimeProbes,
  OpenCodeOperationError,
  type OpenCodeRuntimeConnection,
  type ReadOpencodeDirectory,
} from "@openducktor/adapters-opencode-sdk";
import { Effect, Exit } from "effect";
import { createOpenCodeLiveSessionAdapterPreparer } from "../../../adapters/agent-sessions/opencode-live-session-adapter";
import type { WorkflowDesignerApprovalLedger } from "../../../application/mcp/workflows/designer-approval-ledger";
import type { OpenDucktorMcpServerConfigResolver } from "../../../adapters/mcp/openducktor-mcp-server-config";
import { createOpenCodeRuntimeStarter } from "../../../adapters/opencode/opencode-runtime-starter";
import { resolveOpenCodeGlobalConfigDirectory } from "../../../adapters/opencode/opencode-standalone-process";
import type { RuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";
import type { WorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import {
  causeToHostBoundaryError,
  HostResourceError,
  toHostOperationError,
} from "../../../effect/host-errors";
import type { RuntimeLiveSessionLifecyclePort } from "../../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeSessionOperations } from "../../../adapters/runtimes/runtime-session-operations";
import type { AgentRuntimesReaderPort } from "../../../ports/agent-runtimes-reader-port";
import type { RuntimeStarterPort } from "../../../ports/runtime-registry-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";

export type CreateOpenCodeRuntimeCompositionInput = {
  /** The saved OpenCode permissions of a new or forked session. */
  agentRuntimes: AgentRuntimesReaderPort;
  /** Receives the one-time approvals of Workflow designer approval tools. The MCP bridge reads them. */
  designerApprovals: WorkflowDesignerApprovalLedger;
  /** Process working directory of the shared OpenCode server, such as the user home directory. */
  launchDirectory: string;
  liveSessionLifecycle: RuntimeLiveSessionLifecyclePort;
  readEnv: () => NodeJS.ProcessEnv;
  resolveMcpServerConfig: OpenDucktorMcpServerConfigResolver;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  runtimeProfileService: Pick<RuntimeProfileService, "resolveLaunchSettings">;
  filesystem: Pick<FilesystemPort, "exists">;
  /** The worktree gates of the runner. A native read of a worktree holds its read gate. */
  taskSessionLifecycleCoordinator: Pick<WorktreeGates, "runWorktreeRead">;
  toolDiscovery: ToolDiscoveryPort;
};

type OpenCodeRuntimeComposition = {
  runtimeStarter: RuntimeStarterPort;
  sessionOperations: RuntimeSessionOperations;
};

export const createOpenCodeRuntimeComposition = ({
  agentRuntimes,
  designerApprovals,
  launchDirectory,
  liveSessionLifecycle,
  readEnv,
  resolveMcpServerConfig,
  resolveWorkflowRolePolicy,
  runtimeProfileService,
  filesystem,
  taskSessionLifecycleCoordinator,
  toolDiscovery,
}: CreateOpenCodeRuntimeCompositionInput): OpenCodeRuntimeComposition => {
  const connections = new Map<string, OpenCodeRuntimeConnection>();
  const requireConnection = (runtimeId: string) =>
    Effect.suspend(() => {
      const connection = connections.get(runtimeId);
      return connection
        ? Effect.succeed(createOpenCodeRuntimeProbes(connection))
        : Effect.fail(
            new HostResourceError({
              resource: "OpenCode connection",
              message:
                "The owned OpenCode V2 connection closed. Restart OpenCode from Diagnostics.",
            }),
          );
    });
  const creationSettings = createOpenCodeCreationSettings(agentRuntimes);
  const readDirectory: ReadOpencodeDirectory = (directory, read) =>
    Effect.runPromise(
      taskSessionLifecycleCoordinator.runWorktreeRead(
        directory,
        Effect.gen(function* () {
          if (!(yield* filesystem.exists(directory))) {
            return null;
          }
          return yield* Effect.tryPromise({
            try: read,
            catch: (cause) =>
              cause instanceof OpenCodeOperationError
                ? cause
                : toHostOperationError(cause, "opencode-live-session.read-directory", {
                    directory,
                  }),
          });
        }),
      ),
    );
  const resolveOpencodeMcpServerConfig: ManagedMcpServerResolver = async (workspaceId) => {
    const exit = await Effect.runPromiseExit(resolveMcpServerConfig(workspaceId));
    if (Exit.isSuccess(exit)) return exit.value;
    throw causeToHostBoundaryError(exit.cause);
  };

  const runtimeStarter = createOpenCodeRuntimeStarter({
    onConnectionReady: (connection) => {
      connections.set(connection.runtimeId, connection);
    },
    onConnectionClosed: (runtimeId) => {
      connections.delete(runtimeId);
    },
    toolDiscovery,
    readEnv,
    launchDirectory,
    liveSessionLifecycle,
    runtimeProfileService,
    prepareLiveSessionAdapter: createOpenCodeLiveSessionAdapterPreparer({
      createAgentAssets: (assets, assetOptions) =>
        createOpenCodeAgentAssetAdapter({
          assets,
          readEnv: assetOptions?.readEnv ?? readEnv,
        }),
      liveSessionLifecycle,
      resolveWorkflowRolePolicy,
      designerApprovals,
      prepareRuntime: createPrepareOpencodeSessionRuntime({
        readDirectory,
        // An archive holds the worktree gate while it waits for a refresh to end, so a kept session
        // does not wait for that gate.
        directoryExists: (directory) => Effect.runPromise(filesystem.exists(directory)),
        resolveCreationSettings: (scope) => Effect.runPromise(creationSettings.resolve(scope)),
        resolveMcpServerConfig: resolveOpencodeMcpServerConfig,
        resolveWorkflowRolePolicy,
        globalConfigDirectory: resolveOpenCodeGlobalConfigDirectory(readEnv()),
      }),
    }),
  });
  return {
    runtimeStarter,
    sessionOperations: {
      stopSession: (input, runtime) =>
        requireConnection(runtime.runtimeId).pipe(
          Effect.flatMap((probes) =>
            Effect.tryPromise({
              try: () => probes.stopSession(input),
              catch: (cause) => toHostOperationError(cause, "opencode.stopSession"),
            }),
          ),
        ),
      probeSessionStatus: (input, runtime) =>
        requireConnection(runtime.runtimeId).pipe(
          Effect.flatMap((probes) =>
            Effect.tryPromise({
              try: () => probes.probeSessionStatus(input),
              catch: (cause) => toHostOperationError(cause, "opencode.probeSessionStatus"),
            }),
          ),
        ),
    },
  };
};
