import type { RoutineApprovals } from "../../../ports/routine-approvals-port";
import { toHostOperationError } from "../../../effect/host-errors";
import { createCheckoutPathResolver } from "../shared/node-checkout-path";
import { createClaudeAgentAssets } from "../../../adapters/agent-assets/claude-agent-asset-behavior";
import { createClaudeTextGeneration } from "../../../adapters/claude/claude-text-generation";
import type { RuntimeProfileId } from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import type { ClaudeLaunchPolicyPort } from "../../../application/runtimes/claude-launch-policy";
import { formatRuntimeProfileLabel } from "../../../domain/runtimes/runtime-profile-launch-fields";
import type { RuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";
import { Effect } from "effect";
import {
  createClaudeAgentSdkEventHub,
  createClaudeLiveSessionAdapterPreparer,
} from "../../../adapters/agent-sessions/claude-live-session-adapter";
import { createClaudeAgentSdkService } from "../../../adapters/claude/claude-agent-sdk-service";
import { createClaudeAgentSdkSessionStore } from "../../../adapters/claude/claude-agent-sdk-session-store";
import type {
  ClaudeMcpBridgeConnectionResolver,
  ClaudeSessionStore,
} from "../../../adapters/claude/claude-agent-sdk-types";
import { createClaudeRuntimeStarter } from "../../../adapters/claude/claude-runtime-starter";
import { createClaudeSdkHelperClient } from "../../../adapters/claude/claude-sdk-helper-client";
import type { RuntimeSessionOperations } from "../../../adapters/runtimes/runtime-session-operations";
import type { RuntimeWorkingDirectoryDependencies } from "../../../application/runtimes/runtime-working-directory";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { RuntimeExecutableProbePort } from "../../../ports/runtime-executable-probe-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeStarterPort } from "../../../ports/runtime-registry-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";

export type ClaudeRuntimeComposition = {
  sessionOperations: RuntimeSessionOperations;
  runtimeStarter: RuntimeStarterPort;
};

export type CreateClaudeRuntimeCompositionInput = {
  liveSessionLifecycle: RuntimeLiveSessionLifecyclePort;
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void, never>;
  readRuntimeVersion: (profileId?: RuntimeProfileId) => string | null;
  resolveMcpBridgeConnection: ClaudeMcpBridgeConnectionResolver;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  routineApprovals: RoutineApprovals;
  /** The composer prediction setting of the runner. */
  composerPredictionsEnabled: () => boolean;
  runtimeExecutableProbe: RuntimeExecutableProbePort;
  runtimeProfileService: Pick<RuntimeProfileService, "resolveLaunchSettings">;
  launchPolicy: ClaudeLaunchPolicyPort;
  toolDiscovery: ToolDiscoveryPort;
  workingDirectoryDependencies: RuntimeWorkingDirectoryDependencies;
};

/**
 * Composes the Claude runtimes of this host.
 * Each started runtime profile owns its own event hub, session store, SDK helper worker thread,
 * and `ClaudeAgentSdkService` with its own file-search cache.
 * A runtime release stops every session of that start, disposes the service, and stops its worker.
 */
export const createClaudeRuntimeComposition = ({
  liveSessionLifecycle,
  onBackgroundFailure,
  readRuntimeVersion,
  resolveMcpBridgeConnection,
  resolveWorkflowRolePolicy,
  routineApprovals,
  composerPredictionsEnabled,
  runtimeExecutableProbe,
  runtimeProfileService,
  launchPolicy,
  toolDiscovery,
  workingDirectoryDependencies,
}: CreateClaudeRuntimeCompositionInput): ClaudeRuntimeComposition => {
  const resolveCheckoutPath = createCheckoutPathResolver(
    workingDirectoryDependencies.workspaceSettingsService,
  );
  const sessionStoresByRuntimeId = new Map<string, ClaudeSessionStore>();
  const prepareLiveSessionAdapter: Parameters<
    typeof createClaudeRuntimeStarter
  >[0]["prepareLiveSessionAdapter"] = (runtime, claudeExecutablePath, launch) => {
    const eventHub = createClaudeAgentSdkEventHub();
    const sessionStore = createClaudeAgentSdkSessionStore({ emit: eventHub.emit });
    const { env: processEnv, arguments: profileArguments, loginFolder, redact } = launch;
    const profileLabel = formatRuntimeProfileLabel(launch.profile);
    const sdkHelpers = createClaudeSdkHelperClient({ env: processEnv, redact });
    sessionStoresByRuntimeId.set(runtime.runtimeId, sessionStore);
    const service = createClaudeAgentSdkService({
      resolveCheckoutPath: (workspaceId) =>
        resolveCheckoutPath(workspaceId).pipe(
          Effect.mapError((cause) => toHostOperationError(cause, "claude.resolveCheckoutPath")),
        ),
      claudeExecutablePath,
      launchPolicy,
      emit: eventHub.emit,
      onBackgroundFailure,
      processEnv,
      profileLabel,
      loginFolder,
      sdkHelpers,
      onDispose: () =>
        Effect.promise(() => sdkHelpers.dispose()).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              sessionStoresByRuntimeId.delete(runtime.runtimeId);
            }),
          ),
        ),
      resolveMcpBridgeConnection,
      resolveWorkflowRolePolicy,
      routineApprovals,
      composerPredictionsEnabled,
      sessionStore,
      toolDiscovery,
      readRuntimeVersion: () => readRuntimeVersion(runtime.runtimeProfileId),
      profileArguments,
      redact,
    });
    return createClaudeLiveSessionAdapterPreparer({
      eventHub,
      liveSessionLifecycle,
      sdkHelpers,
      service,
      sessionStore,
      runtimeServices: {
        textGeneration: createClaudeTextGeneration({
          claudeExecutablePath,
          processEnv,
          profileLabel,
          loginFolder,
          profileArguments,
          redact,
        }),
        agentAssets: createClaudeAgentAssets({
          runtime: { claudeExecutablePath, processEnv },
        }),
      },
      workingDirectoryDependencies,
    })(runtime);
  };

  return {
    sessionOperations: {
      stopSession: (input, runtime) =>
        sessionStoresByRuntimeId.get(runtime.runtimeId)?.stopSession(input) ?? Effect.void,
      probeSessionStatus: (input, runtime) =>
        sessionStoresByRuntimeId.get(runtime.runtimeId)?.probeSessionStatus(input) ??
        Effect.succeed({ supported: true, hasLiveSession: false }),
    },
    runtimeStarter: createClaudeRuntimeStarter({
      liveSessionLifecycle,
      prepareLiveSessionAdapter,
      runtimeExecutableProbe,
      runtimeProfileService,
      toolDiscovery,
    }),
  };
};
