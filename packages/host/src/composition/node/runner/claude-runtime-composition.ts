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
import type { HostRuntimeDistribution } from "../../../adapters/runtimes/runtime-distribution";
import type { ClaudeRuntimeSessionOperationsPort } from "../../../adapters/runtimes/runtime-session-operations";
import type { RuntimeWorkingDirectoryDependencies } from "../../../application/runtimes/runtime-working-directory";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { RuntimeExecutableProbePort } from "../../../ports/runtime-executable-probe-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeStarterPort } from "../../../ports/runtime-registry-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";

export type ClaudeRuntimeComposition = {
  sessionOperations: ClaudeRuntimeSessionOperationsPort;
  runtimeStarter: RuntimeStarterPort;
};

export type CreateClaudeRuntimeCompositionInput = {
  liveSessionLifecycle: RuntimeLiveSessionLifecyclePort;
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void, never>;
  readEnv: () => NodeJS.ProcessEnv;
  readRuntimeVersion?: (profileId?: RuntimeProfileId) => string | null;
  resolveMcpBridgeConnection: ClaudeMcpBridgeConnectionResolver;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  /** The composer prediction setting of the runner. */
  composerPredictionsEnabled: () => boolean;
  runtimeExecutableProbe: RuntimeExecutableProbePort;
  runtimeDistribution: HostRuntimeDistribution;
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
  readEnv,
  readRuntimeVersion,
  resolveMcpBridgeConnection,
  resolveWorkflowRolePolicy,
  composerPredictionsEnabled,
  runtimeExecutableProbe,
  runtimeDistribution,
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
    const processEnv = launch?.env ?? readEnv();
    const profileLabel = launch ? formatRuntimeProfileLabel(launch.profile) : "Claude";
    const loginFolder = launch?.loginFolder ?? null;
    const sdkHelpers = createClaudeSdkHelperClient({
      env: processEnv,
      redact: launch?.redact,
    });
    sessionStoresByRuntimeId.set(runtime.runtimeId, sessionStore);
    const agentSdkServiceInput: Parameters<typeof createClaudeAgentSdkService>[0] = {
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
      composerPredictionsEnabled,
      runtimeDistribution,
      sessionStore,
      toolDiscovery,
    };
    if (readRuntimeVersion) {
      agentSdkServiceInput.readRuntimeVersion = () => readRuntimeVersion(runtime.runtimeProfileId);
    }
    const textGenerationInput: Parameters<typeof createClaudeTextGeneration>[0] = {
      claudeExecutablePath,
      processEnv,
      profileLabel,
      loginFolder,
    };
    if (launch) {
      agentSdkServiceInput.profileArguments = launch.arguments;
      agentSdkServiceInput.redact = launch.redact;
      textGenerationInput.profileArguments = launch.arguments;
      textGenerationInput.redact = launch.redact;
    }
    return createClaudeLiveSessionAdapterPreparer({
      eventHub,
      liveSessionLifecycle,
      sdkHelpers,
      service: createClaudeAgentSdkService(agentSdkServiceInput),
      sessionStore,
      runtimeServices: {
        textGeneration: createClaudeTextGeneration(textGenerationInput),
        agentAssets: createClaudeAgentAssets({
          runtime: { claudeExecutablePath, processEnv: agentSdkServiceInput.processEnv ?? {} },
        }),
      },
      workingDirectoryDependencies,
    })(runtime);
  };

  return {
    sessionOperations: {
      stopSession: (input, runtime) => {
        const store = runtime ? sessionStoresByRuntimeId.get(runtime.runtimeId) : undefined;
        return store ? store.stopSession(input) : Effect.void;
      },
      probeSessionStatus: (input, runtime) => {
        const store = runtime ? sessionStoresByRuntimeId.get(runtime.runtimeId) : undefined;
        return store
          ? store.probeSessionStatus(input)
          : Effect.succeed({ supported: true, hasLiveSession: false });
      },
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
