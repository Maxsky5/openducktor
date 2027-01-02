import type { RoutineApprovals } from "../../../ports/routine-approvals-port";
import type { WorkflowsMcpReadiness } from "../../../application/mcp/workflows/workflows-mcp-readiness";
import {
  type AntigravityRuntimeConfig,
  resolveAntigravitySessionMode,
} from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import { Effect } from "effect";
import type { RuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";
import type { HostError } from "../../../effect/host-errors";
import { createAntigravityLiveSessionAdapterPreparer } from "../../../adapters/agent-sessions/antigravity-live-session-adapter";
import { createAntigravityRuntimeStarter } from "../../../adapters/antigravity/antigravity-runtime-starter";
import { AntigravityRuntimeSessions } from "../../../adapters/antigravity/antigravity-runtime-sessions";
import type { CodexDirectoryMatcher } from "../../../adapters/codex/codex-directory-identity";
import { createWorkspaceFileSearch } from "../../../adapters/file-search/workspace-file-search";
import type { OpenDucktorMcpServerConfigResolver } from "../../../adapters/mcp/openducktor-mcp-server-config";
import type { RuntimeSessionOperations } from "../../../adapters/runtimes/runtime-session-operations";
import type { RuntimeLiveSessionLifecyclePort } from "../../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeStarterPort } from "../../../ports/runtime-registry-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";

export type AntigravityRuntimeComposition = {
  readonly sessionOperations: RuntimeSessionOperations;
  readonly runtimeStarter: RuntimeStarterPort;
};

/**
 * Composes the shared Antigravity runtime of this host. Each runtime start prepares one live
 * adapter for one `agy acp` process, and the session operations find it by its runtime ID.
 */
export const createAntigravityRuntimeComposition = ({
  attachmentStageDirectory,
  clientVersion,
  composerPredictionsEnabled,
  directoriesMatch,
  launchDirectory,
  liveSessionLifecycle,
  readEnv,
  readRuntimeSettings,
  resolveMcpServerConfig,
  resolveWorkflowRolePolicy,
  runtimeProfileService,
  toolDiscovery,
  workflowsReadiness,
  routineApprovals,
}: {
  attachmentStageDirectory: string;
  clientVersion: string;
  /** The composer prediction setting, read when each shared process starts. */
  composerPredictionsEnabled: () => boolean;
  directoriesMatch: CodexDirectoryMatcher;
  launchDirectory: string;
  liveSessionLifecycle: RuntimeLiveSessionLifecyclePort;
  readEnv: () => NodeJS.ProcessEnv;
  /** The Antigravity runtime settings. A session reads them when it starts or opens again. */
  readRuntimeSettings: () => Effect.Effect<
    Pick<AntigravityRuntimeConfig, "defaults" | "roleOverrides">,
    HostError
  >;
  resolveMcpServerConfig: OpenDucktorMcpServerConfigResolver;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  /** The `openducktor_workflows` ready calls that a Workflow designer session waits for. */
  workflowsReadiness: WorkflowsMcpReadiness;
  routineApprovals: RoutineApprovals;
  runtimeProfileService: Pick<RuntimeProfileService, "resolveLaunchSettings">;
  toolDiscovery: ToolDiscoveryPort;
}): AntigravityRuntimeComposition => {
  const runtimeSessions = new AntigravityRuntimeSessions();
  const runtimeStarter = createAntigravityRuntimeStarter({
    clientVersion,
    launchDirectory,
    liveSessionLifecycle,
    prepareLiveSessionAdapter: createAntigravityLiveSessionAdapterPreparer({
      attachmentStageDirectory,
      createFileSearch: () => createWorkspaceFileSearch(),
      directoriesMatch,
      liveSessionLifecycle,
      readEnv,
      resolveMcpServerConfig,
      resolveSessionMode: (sessionScope) =>
        readRuntimeSettings().pipe(
          Effect.map((settings) =>
            resolveAntigravitySessionMode(
              settings,
              sessionScope.kind === "workflow" ? sessionScope.role : null,
            ),
          ),
        ),
      resolveWorkflowRolePolicy,
      runtimeSessions,
      workflowsReadiness,
      routineApprovals,
    }),
    readEnv,
    composerPredictionsEnabled,
    runtimeProfileService,
    toolDiscovery,
  });
  return { runtimeStarter, sessionOperations: runtimeSessions.operations };
};
