import { Effect, Exit, FiberSet, Scope } from "effect";
import {
  createServerWorkspaceSettingsReads,
  type RunnerLocalCheckouts,
} from "../../../adapters/runner-link/runner-side/server-reads";
import { createAgentAssetService } from "../../../application/agent-assets/agent-asset-service";
import { createSessionMcpService } from "../../../application/agent-assets/session-mcp-service";
import { createGeneratedImageReadService } from "../../../application/agent-sessions/generated-image-read-service";
import type { SessionProfileIdLookup } from "../../../application/agent-sessions/session-profile-resolver";
import { requireRecordedSessionDirectory } from "../../../application/runtimes/runtime-history-working-directory";
import {
  causeMessage,
  type HostError,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import { createAgentAssetCommandHandlers } from "../../../interface/commands/agent-asset-command-handlers";
import { createGeneratedImageCommandHandlers } from "../../../interface/commands/generated-image-command-handlers";
import type { ClaudeSessionMetadataPort } from "../../../ports/claude-session-metadata-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { GeneratedImageFilePort } from "../../../ports/generated-image-file-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import type { WorktreeStartPort } from "../../../ports/worktree-start-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import {
  createSessionToolOperationHandlers,
  type NodeRunnerSessionAdapters,
} from "../../../interface/runner-link/runner/session-tool-operation-handlers";
import type { NodeRunnerRuntimes } from "../../../interface/runner-link/runner/runtime-operation-handlers";
import { createHostRuntimeDefinitionsService } from "../shared/create-host-runtime-definitions-service";

/** The files of the generated images and the native Claude metadata of the runner machine. */
export type NodeRunnerSessionToolPorts = {
  generatedImageFiles: GeneratedImageFilePort;
  claudeSessionMetadata: ClaudeSessionMetadataPort;
};

type SessionToolLive = NodeRunnerSessionAdapters & {
  readonly runtimeRegistry: Pick<RuntimeRegistryPort, "requireReady">;
  readonly waitForRuntimeStart: NodeRunnerRuntimes["waitForRuntimeStart"];
  readonly resolveSessionProfileId: SessionProfileIdLookup;
};

/**
 * The runner work that reads the live session adapters or the native session files: generated
 * images, agent assets, runtime admission holds, Workspace Session import reads, and the native
 * Claude metadata. The server reads the workspace settings for them.
 */
export const createSessionToolRunnerServices = (
  link: Pick<ServerLinkPort, "server">,
  machine: {
    sessionTools: NodeRunnerSessionToolPorts;
    git: MachineGitPort;
    filesystem: Pick<FilesystemPort, "canonicalize" | "exists" | "homeDirectory">;
    worktreeFiles: Pick<MachineWorktreeFilePort, "resolvePathWithinRoot">;
    paths: MachinePathsPort;
    worktreeBases: WorktreeBasesPort;
    store: RunnerLocalCheckouts["store"];
  },
  /** The runner step that resolves the task worktree of a session start. */
  taskTargets: Pick<WorktreeStartPort, "resolveTaskTarget">,
  live: SessionToolLive,
  reportFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>,
) => {
  const settings = createServerWorkspaceSettingsReads(link.server, machine);
  const images = createGeneratedImageReadService(
    live.adapterRegistry,
    machine.sessionTools.generatedImageFiles,
    createHostRuntimeDefinitionsService(),
    (ref) =>
      requireRecordedSessionDirectory(
        {
          gitPort: machine.git,
          filesystem: machine.filesystem,
          worktreeBases: machine.worktreeBases,
          workspaceSettingsService: settings,
          worktreeFiles: machine.worktreeFiles,
        },
        ref,
      ),
    live.resolveSessionProfileId,
  );
  // The background work of the agent assets ends before the runtimes stop.
  const backgroundScope = Scope.makeUnsafe();
  const background = Effect.runSync(Scope.provide(FiberSet.make<void>(), backgroundScope));
  const runInBackground = (effect: Effect.Effect<void, HostError>) => {
    Effect.runSync(
      FiberSet.run(
        background,
        effect.pipe(
          Effect.catchCause((cause) =>
            reportFailure(
              new HostOperationError({
                operation: "agent-assets.background",
                message: `Agent asset background work stopped unexpectedly: ${causeMessage(cause)}`,
                cause,
              }),
            ),
          ),
        ),
      ),
    );
  };
  const assets = createAgentAssetService({
    runtimeRegistry: live.runtimeRegistry,
    adapterRegistry: live.adapterRegistry,
    settings,
    git: machine.git,
    homeDirectory: () => machine.filesystem.homeDirectory(),
    runInBackground,
  });
  const sessionMcp = createSessionMcpService({
    runtimeRegistry: {
      requireReady: (runtimeProfileId) =>
        Effect.andThen(
          live.waitForRuntimeStart(runtimeProfileId),
          live.runtimeRegistry.requireReady(runtimeProfileId),
        ),
    },
    adapterRegistry: live.adapterRegistry,
    settings,
    taskTargets,
    git: machine.git,
    homeDirectory: () => machine.filesystem.homeDirectory(),
  });
  return {
    operations: createSessionToolOperationHandlers(
      sessionMcp,
      machine.sessionTools.claudeSessionMetadata,
      live,
    ),
    commands: {
      ...createGeneratedImageCommandHandlers(images),
      ...createAgentAssetCommandHandlers(assets, sessionMcp),
    },
    /** Ends the background work of the agent assets. It runs before the runtimes stop. */
    shutdown: () => Scope.close(backgroundScope, Exit.void),
  };
};
