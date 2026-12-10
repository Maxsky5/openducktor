import { homedir } from "node:os";
import {
  defaultRuntimeProfileId,
  resolveCodexEffectivePolicy,
  type RuntimeKind,
} from "@openducktor/contracts";
import { requireCodexPolicy } from "../../application/runtimes/codex-session-policy";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import {
  createRuntimeOrchestrator,
  describeRuntimeStatusChange,
  type RuntimeAdmissionGate,
  type RuntimeObserver,
} from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import { createCodexLiveSessionAdapterPreparer } from "../../adapters/agent-sessions/codex-live-session-adapter";
import { createCodexRuntimeStarter } from "../../adapters/codex/codex-runtime-starter";
import { createCodexDirectoryMatcher } from "../../adapters/codex/codex-directory-identity";
import type { McpHostBridgeServer } from "../../adapters/mcp/mcp-host-bridge-server";
import { createOpenDucktorMcpServerConfigResolver } from "../../adapters/mcp/openducktor-mcp-server-config";
import { createRuntimeDrivers } from "../../adapters/runtimes/runtime-drivers";
import { createRuntimeSessionOperations } from "../../adapters/runtimes/runtime-session-operations";
import { createSessionMcpService } from "../../application/agent-assets/session-mcp-service";
import type { AgentSessionLiveStateService } from "../../application/agent-sessions/agent-session-live-state-service";
import { createClaudeLaunchPolicy } from "../../application/runtimes/claude-launch-policy";
import {
  createLiveSessionInventory,
  createRuntimeRegistryPort,
  createRuntimeSettingsSource,
} from "../../application/runtimes/host-runtime-ports";
import { createHostRuntimeService } from "../../application/runtimes/host-runtime-service";
import type { RuntimeDefinitionsService } from "../../application/runtimes/runtime-definitions-service";
import { formatRuntimeProfileLabel } from "../../domain/runtimes/runtime-profile-launch-fields";
import type { RuntimeProfileService } from "../../application/runtimes/runtime-profile-service";
import { createTaskSessionStopService } from "../../application/tasks/task-session-stop-service";
import type { TaskSessionLifecycleCoordinator } from "../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import type { GitPort } from "../../ports/git-port";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import { type WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-model";
import { toHostOperationError, type HostOperationErrorAggregate } from "../../effect/host-errors";
import type { HostEventBusPort } from "../../events/host-event-bus";
import { createUsageReportService } from "../../application/usage/usage-report-service";
import type { TaskOwnershipReader } from "../../ports/task-repository-ports";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { type HostLifecycleLogger, writeHostLifecycleLog } from "../host-lifecycle";
import { resolveClaudeMcpBridgeConnection } from "./claude-mcp-bridge-connection";
import { createAntigravityRuntimeComposition } from "./antigravity-runtime-composition";
import { createClaudeRuntimeComposition } from "./claude-runtime-composition";
import type { NodeHostDefaultPorts } from "./node-host-default-ports";
import { createWorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import { createWorkflowsMcpReadiness } from "../../application/mcp/workflows/workflows-mcp-readiness";
import { createOpenCodeRuntimeComposition } from "./opencode-runtime-composition";
import { createRuntimeStatusPublisher } from "./runtime-lifecycle-publisher";
import { guardRuntimeStart } from "./user-path-guards";

/** Composes the shared runtime of each kind, its registry, and its lifecycle service. */
export const createNodeHostRuntimeComposition = ({
  adapterRegistry,
  clientVersion,
  hostInstanceId,
  configuredRuntimeStarter,
  defaultPorts,
  eventBus,
  lifecycleLogger,
  liveState,
  onBackgroundFailure,
  resolveBridge,
  resolveWorkflowRolePolicy,
  runtimeAdmissionGate,
  runtimeDefinitionsService,
  runtimeProfileService,
  settingsConfig,
  taskOwnership,
  taskReader,
  taskSessionLifecycleCoordinator,
  workingDirectoryDependencies,
  workspaceSettingsService,
}: {
  adapterRegistry: Parameters<typeof createSessionMcpService>[0]["adapterRegistry"];
  clientVersion: string | undefined;
  hostInstanceId: string;
  configuredRuntimeStarter: RuntimeStarterPort | undefined;
  defaultPorts: NodeHostDefaultPorts;
  eventBus: HostEventBusPort | undefined;
  lifecycleLogger: HostLifecycleLogger;
  liveState: AgentSessionLiveStateService;
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void, never>;
  resolveBridge: () => McpHostBridgeServer | undefined;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  runtimeAdmissionGate: RuntimeAdmissionGate;
  runtimeDefinitionsService: RuntimeDefinitionsService;
  runtimeProfileService: RuntimeProfileService;
  settingsConfig: SettingsConfigPort;
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  taskReader: Pick<TaskStorePort, "listAgentSessionsForTasks">;
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  workingDirectoryDependencies: Parameters<
    typeof createClaudeRuntimeComposition
  >[0]["workingDirectoryDependencies"] & { gitPort: GitPort };
  workspaceSettingsService: WorkspaceSettingsService;
}) => {
  const {
    codexAppServer,
    codexTransportRegistry,
    runtimeDistribution,
    runtimeExecutableProbes,
    runtimeHealth,
    toolDiscovery,
    userEnvironment,
    readEnv,
  } = defaultPorts;
  const directoriesMatch = createCodexDirectoryMatcher(defaultPorts.filesystem);
  const mcpServerConfigFor = (runtimeKind: RuntimeKind) =>
    createOpenDucktorMcpServerConfigResolver({
      resolveBridge,
      runtimeDistribution,
      runtimeKind,
      toolDiscovery,
    });
  // Shared runtimes start in the user home directory. Each operation names its own directory.
  const launchDirectory = homedir();
  const claudeRuntime = createClaudeRuntimeComposition({
    launchPolicy: createClaudeLaunchPolicy(settingsConfig),
    liveSessionLifecycle: liveState,
    onBackgroundFailure,
    readEnv,
    readRuntimeVersion: (profileId) =>
      Effect.runSync(orchestrator.status(profileId ?? defaultRuntimeProfileId("claude")))
        ?.version ?? null,
    runtimeExecutableProbe: runtimeExecutableProbes.claude,
    runtimeDistribution,
    runtimeProfileService,
    toolDiscovery,
    workingDirectoryDependencies,
    resolveMcpBridgeConnection: (repoPath, workspaceId) =>
      resolveClaudeMcpBridgeConnection(resolveBridge(), repoPath, workspaceId),
    resolveWorkflowRolePolicy,
  });
  const codexStarterInput: Parameters<typeof createCodexRuntimeStarter>[0] = {
    toolDiscovery,
    codexAppServer: codexTransportRegistry,
    launchDirectory,
    liveSessionLifecycle: liveState,
    prepareLiveSessionAdapter: createCodexLiveSessionAdapterPreparer({
      directoriesMatch,
      // The preparer runs only after the orchestrator exists, at runtime start.
      readRuntimeVersion: (profileId) =>
        Effect.runSync(orchestrator.status(profileId ?? defaultRuntimeProfileId("codex")))
          ?.version ?? null,
      readEnv,
      prepareImageGenerations: defaultPorts.imageWorkers.prepareHistory,
      liveSessionLifecycle: liveState,
      codexAppServer,
      onBackgroundFailure,
      resolveMcpServerConfig: mcpServerConfigFor("codex"),
      resolveRuntimePolicy: ({ sessionScope, externalSessionId }) =>
        settingsConfig.readGlobalConfig().pipe(
          Effect.flatMap(({ agentRuntimes: { codex } }) =>
            Effect.try({
              try: () =>
                sessionScope.kind === "workflow"
                  ? resolveCodexEffectivePolicy(
                      codex,
                      sessionScope.role,
                      !resolveWorkflowRolePolicy({ ...sessionScope, externalSessionId }).readOnly,
                    )
                  : resolveCodexEffectivePolicy(codex, null, false),
              catch: (cause) => toHostOperationError(cause, "codex.resolve-runtime-policy"),
            }).pipe(Effect.flatMap(requireCodexPolicy)),
          ),
        ),
      resolveWorkflowRolePolicy,
    }),
    readEnv,
    runtimeProfileService,
  };
  if (clientVersion) codexStarterInput.clientVersion = clientVersion;
  // OpenCode approval replies record into it. The MCP bridge consumes it.
  const designerApprovals = createWorkflowDesignerApprovalLedger();
  // The MCP bridge records `openducktor_workflows` ready calls. Antigravity waits for them.
  const workflowsReadiness = createWorkflowsMcpReadiness();
  const opencodeRuntime = createOpenCodeRuntimeComposition({
    designerApprovals,
    launchDirectory,
    liveSessionLifecycle: liveState,
    readEnv,
    resolveMcpServerConfig: mcpServerConfigFor("opencode"),
    resolveWorkflowRolePolicy,
    runtimeProfileService,
    settingsConfig,
    taskSessionLifecycleCoordinator,
    toolDiscovery,
  });
  const antigravityRuntime = createAntigravityRuntimeComposition({
    workflowsReadiness,
    attachmentStageDirectory: defaultPorts.localAttachments.stageDirectory(),
    clientVersion,
    directoriesMatch,
    launchDirectory,
    liveSessionLifecycle: liveState,
    readEnv,
    readRuntimeSettings: () =>
      settingsConfig
        .readGlobalConfig()
        .pipe(Effect.map(({ agentRuntimes }) => agentRuntimes.antigravity)),
    resolveMcpServerConfig: mcpServerConfigFor("antigravity"),
    resolveWorkflowRolePolicy,
    runtimeProfileService,
    toolDiscovery,
  });
  const runtimeStarters = {
    antigravity: antigravityRuntime.runtimeStarter,
    claude: claudeRuntime.runtimeStarter,
    codex: createCodexRuntimeStarter(codexStarterInput),
    opencode: opencodeRuntime.runtimeStarter,
  } satisfies Record<RuntimeKind, RuntimeStarterPort>;
  const descriptorFor = (kind: RuntimeKind) => {
    const descriptor = runtimeDefinitionsService
      .listRuntimeDefinitions()
      .find((definition) => definition.kind === kind);
    if (!descriptor) throw new Error(`Runtime definition for ${kind} is missing.`);
    return descriptor;
  };
  const publishRuntimeStatus = eventBus
    ? createRuntimeStatusPublisher(eventBus, hostInstanceId)
    : () => {};
  const writeLog = (level: "info" | "error", message: string) =>
    Effect.runFork(
      writeHostLifecycleLog(lifecycleLogger, level, message).pipe(
        Effect.catch(onBackgroundFailure),
      ),
    );
  // Every runtime state change reaches the host log, even when no frontend is connected.
  const observer: RuntimeObserver = {
    statusChanged: (change) => {
      publishRuntimeStatus(
        {
          id: change.runtimeProfileId,
          runtimeKind: change.runtimeKind,
          name: change.profileName,
          removed: change.removed,
          revision: change.revision,
          status: change.status,
        },
        change.status,
      );
      if (!change.status) return;
      const profileLabel = formatRuntimeProfileLabel({
        runtimeKind: change.runtimeKind,
        name: change.profileName,
      });
      const log = describeRuntimeStatusChange(change.previousState, change.status, profileLabel);
      if (log) writeLog(log.level, log.message);
    },
    backgroundFailure: (message) => writeLog("error", message),
  };
  const startGuard = guardRuntimeStart(
    configuredRuntimeStarter ?? {
      startRuntime: (runtimeInput) =>
        runtimeStarters[runtimeInput.runtimeKind].startRuntime(runtimeInput),
    },
    userEnvironment,
  );
  const orchestrator = createRuntimeOrchestrator({
    drivers: createRuntimeDrivers({
      descriptorFor,
      starters: {
        opencode: startGuard,
        codex: startGuard,
        claude: startGuard,
        antigravity: startGuard,
      },
      sessionOperations: createRuntimeSessionOperations({
        directoriesMatch,
        opencode: opencodeRuntime.sessionOperations,
        codexAppServer,
        claudeAgentSdk: claudeRuntime.sessionOperations,
        antigravity: antigravityRuntime.sessionOperations,
      }),
      runtimeHealth,
      toolDiscovery,
      readEnv,
    }),
    settings: createRuntimeSettingsSource(settingsConfig, runtimeProfileService),
    liveSessions: createLiveSessionInventory(liveState),
    observer,
    admission: runtimeAdmissionGate,
  });
  const usageReportService = createUsageReportService({
    index: defaultPorts.usageIndex,
    settingsConfig,
    runtimeProfileService,
    taskOwnership,
    // The host time zone dates the activity.
    timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: Date.now,
  });
  const hostRuntimeService = createHostRuntimeService({
    hostInstanceId,
    orchestrator,
    settingsService: workspaceSettingsService,
    runtimeProfileService,
    onProfilesCommitted: usageReportService.syncCommittedProfiles,
  });
  const registry = createRuntimeRegistryPort(orchestrator);
  const sessionMcpService = createSessionMcpService({
    runtimeRegistry: registry,
    adapterRegistry,
    settings: workspaceSettingsService,
    settingsConfig,
    git: workingDirectoryDependencies.gitPort,
    homeDirectory: () => defaultPorts.filesystem.homeDirectory(),
  });
  const taskSessionStopService = createTaskSessionStopService({
    gitPort: workingDirectoryDependencies.gitPort,
    runtimeDefinitionsService,
    runtimeRegistry: registry,
    taskReader,
  });
  return {
    workflowsBridge: { designerApprovals, workflowsReadiness },
    hostInstanceId,
    hostRuntimeService,
    registry,
    usageReportService,
    sessionMcpService,
    taskSessionStopService,
  };
};
